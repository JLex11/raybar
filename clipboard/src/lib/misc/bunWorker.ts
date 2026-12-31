import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import type { ClipboardHost } from '../common/host.js';
import type { Language } from '../database/database.js';
import type { PickerMode, WorkerOp, WorkerRequestMap, WorkerResponse } from './bunWorkerProtocol.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_all_async');

interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (reason: Error) => void;
	timeoutId: number;
}

function resolveBunPath(): string | null {
	const fromPath = GLib.find_program_in_path('bun');
	if (fromPath) return fromPath;

	const homeBun = GLib.build_filenamev([GLib.get_home_dir(), '.bun', 'bin', 'bun']);
	if (GLib.file_test(homeBun, GLib.FileTest.IS_EXECUTABLE)) return homeBun;

	return null;
}

function resolveAotPath(ext: ClipboardHost): string | null {
	const aotPath = GLib.build_filenamev([ext.path, 'worker', 'spotlight-worker.aot']);
	if (GLib.file_test(aotPath, GLib.FileTest.IS_REGULAR)) return aotPath;

	return null;
}

function resolveOcrAotPath(ext: ClipboardHost): string | null {
	const aotPath = GLib.build_filenamev([ext.path, 'worker', 'spotlight-ocr.aot']);
	if (GLib.file_test(aotPath, GLib.FileTest.IS_REGULAR)) return aotPath;

	return null;
}

export class BunWorkerClient {
	private readonly _bunPath: string | null;
	private readonly _aotPath: string | null;
	private readonly _ocrAotPath: string | null;
	private readonly _encoder = new TextEncoder();
	private readonly _decoder = new TextDecoder();
	private readonly _pending = new Map<number, PendingRequest>();

	private _process: Gio.Subprocess | null = null;
	private _stdin: Gio.OutputStream | null = null;
	private _stdout: Gio.DataInputStream | null = null;
	private _stderr: Gio.DataInputStream | null = null;
	private _cancellable: Gio.Cancellable | null = null;
	private _writeChain: Promise<void> = Promise.resolve();
	private _nextId: number = 1;
	private _languages: Language[] = [];
	private _readyPromise: Promise<void> | null = null;
	private _readyResolve: (() => void) | null = null;
	private _readyReject: ((reason: Error) => void) | null = null;
	private _hasBeenReady: boolean = false;
	private _lastDbPath: string | null | undefined = undefined;
	private _databaseNeedsRestore: boolean = false;
	private _ocrConfig: { enabled: boolean; languages: string } | null = null;
	private _reinitPromise: Promise<void> | null = null;
	private _destroyed: boolean = false;
	private _disabled: boolean = false;

	constructor(private ext: ClipboardHost) {
		this._bunPath = resolveBunPath();
		this._aotPath = resolveAotPath(ext);
		this._ocrAotPath = resolveOcrAotPath(ext);
	}

	get isAvailable(): boolean {
		return !this._destroyed && !this._disabled && this._bunPath !== null && this._aotPath !== null;
	}

	get canSearchDatabase(): boolean {
		return this.isAvailable && this._lastDbPath !== undefined;
	}

	get languages(): Language[] {
		return this._languages;
	}

	public start(): boolean {
		if (!this.isAvailable) return false;
		if (this._process) return true;

		try {
			this._cancellable = new Gio.Cancellable();
			this._writeChain = Promise.resolve();
			this._readyPromise = new Promise<void>((resolve, reject) => {
				this._readyResolve = resolve;
				this._readyReject = reject;
			});

			// Prevent unhandled rejection when start() is called eagerly without awaiting waitReady()
			this._readyPromise.catch(() => {});

			const flags =
				Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
			const launcher = Gio.SubprocessLauncher.new(flags);
			launcher.setenv('OMP_THREAD_LIMIT', '1', false);
			if (this._ocrAotPath) {
				launcher.setenv('SPOTLIGHT_OCR_AOT', this._ocrAotPath, true);
			}
			const proc = launcher.spawnv([this._bunPath!, '--aot-program-file', this._aotPath!]);
			this._process = proc;
			this._stdin = proc.get_stdin_pipe();
			this._stdout = new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe()! });
			this._stderr = new Gio.DataInputStream({ base_stream: proc.get_stderr_pipe()! });

			this.readNextStdoutLine();
			this.readNextStderrLine();
			return true;
		} catch (err) {
			this.ext.logger.error('Failed to spawn Bun worker', err);
			this.disableAndFallback();
			return false;
		}
	}

	public disableAndFallback(): void {
		if (this._disabled) return;
		this._disabled = true;

		const reason = new Error('Bun worker disabled');
		this.rejectAllPending(reason);
		this._readyReject?.(reason);
		this._readyResolve = null;
		this._readyReject = null;
		this.cleanupProcess();
		this.ext.fallbackToLocalHljs();
	}

	public async waitReady(timeoutMs: number = 5000): Promise<void> {
		if (!this._process && !this.start()) {
			throw new Error('Bun worker is not available');
		}
		if (!this._readyPromise) return;

		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
				if (!settled) {
					settled = true;
					reject(new Error('Bun worker ready timeout'));
				}
				return GLib.SOURCE_REMOVE;
			});

			this._readyPromise!.then(
				() => {
					if (!settled) {
						settled = true;
						GLib.source_remove(timeoutId);
						resolve();
					}
				},
				(err) => {
					if (!settled) {
						settled = true;
						GLib.source_remove(timeoutId);
						reject(err instanceof Error ? err : new Error(String(err)));
					}
				},
			);
		});
	}

	public async request<K extends WorkerOp>(
		op: K,
		params: WorkerRequestMap[K]['params'],
		timeoutMs: number = 15000,
	): Promise<WorkerRequestMap[K]['result']> {
		if (this._destroyed) throw new Error('Bun worker has been destroyed');

		const isLifecycleDbOp = op === 'db.init' || op === 'db.close';
		if (isLifecycleDbOp) {
			this._lastDbPath = undefined;
			this._databaseNeedsRestore = false;
			this._ocrConfig = null;
		}

		if (!this._process) {
			if (!this.start()) {
				throw new Error('Bun worker is not available');
			}
		}
		if (this._readyResolve) await this.waitReady();
		if (this._reinitPromise) {
			await this._reinitPromise;
		} else if (!isLifecycleDbOp && this._databaseNeedsRestore && this._lastDbPath !== undefined) {
			await this.ensureDbInitialized(this._lastDbPath);
		}

		const result = await this.sendRequest(op, params, timeoutMs);
		if (op === 'db.init') {
			this._lastDbPath = (params as WorkerRequestMap['db.init']['params']).path;
		}
		return result;
	}

	private async ensureDbInitialized(path: string | null): Promise<void> {
		if (!this._reinitPromise) {
			this._reinitPromise = this.sendRequest('db.init', { path }, 15000)
				.then(async () => {
					if (this._ocrConfig)
						await this.sendRequest('ocr.configure', { ...this._ocrConfig, backfill: false }, 15000);
					this._databaseNeedsRestore = false;
				})
				.finally(() => {
					this._reinitPromise = null;
				});
		}
		await this._reinitPromise;
	}

	private sendRequest<K extends WorkerOp>(
		op: K,
		params: WorkerRequestMap[K]['params'],
		timeoutMs: number,
	): Promise<WorkerRequestMap[K]['result']> {
		if (this._destroyed) return Promise.reject(new Error('Bun worker has been destroyed'));
		if (!this._process || !this._stdin) {
			return Promise.reject(new Error('Bun worker is not running'));
		}

		const id = this._nextId++;
		const payload = `${JSON.stringify({ id, op, params })}\n`;
		const bytes = this._encoder.encode(payload);

		return new Promise<WorkerRequestMap[K]['result']>((resolve, reject) => {
			const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
				const pending = this._pending.get(id);
				if (pending) {
					this._pending.delete(id);
					pending.reject(new Error(`Bun worker request "${op}" timed out`));
				}
				return GLib.SOURCE_REMOVE;
			});

			this._pending.set(id, {
				resolve: resolve as (value: unknown) => void,
				reject,
				timeoutId,
			});

			const stdin = this._stdin;
			const cancellable = this._cancellable;
			if (!stdin) {
				this.rejectRequest(id, new Error('Bun worker stdin is closed'));
				return;
			}

			this._writeChain = this._writeChain.then(async () => {
				if (this._destroyed || this._stdin !== stdin) return;
				try {
					await stdin.write_all_async(bytes, GLib.PRIORITY_DEFAULT, cancellable);
				} catch (err) {
					this.rejectRequest(id, err instanceof Error ? err : new Error(String(err)));
				}
			});
		});
	}

	public async detectLanguage(code: string): Promise<Language | null> {
		const res = await this.request('hljs.detect', { code });
		return res.language;
	}

	public async highlight(
		code: string,
		language: string | null,
		light: boolean,
	): Promise<{ markup: string; language: Language | null }> {
		return this.request('hljs.highlight', { code, language, light });
	}

	public async searchEntries(
		params: WorkerRequestMap['db.search']['params'],
	): Promise<WorkerRequestMap['db.search']['result']> {
		return this.request('db.search', params);
	}

	public async getImageInfo(path: string): Promise<WorkerRequestMap['img.info']['result']> {
		return this.request('img.info', { path });
	}

	public async queryEmojis(
		params: WorkerRequestMap['emoji.query']['params'],
	): Promise<WorkerRequestMap['emoji.query']['result']> {
		return this.request('emoji.query', params);
	}

	public async recordEmojiUsage(
		char: string,
		kind: PickerMode,
	): Promise<WorkerRequestMap['emoji.recordUsage']['result']> {
		return this.request('emoji.recordUsage', { char, kind });
	}

	public async configureOcr(
		enabled: boolean,
		languages: string,
		backfill: boolean = false,
	): Promise<WorkerRequestMap['ocr.configure']['result']> {
		const result = await this.request('ocr.configure', { enabled, languages, backfill });
		this._ocrConfig = { enabled, languages };
		return result;
	}

	public async getOcrText(id: number, runNow: boolean = false): Promise<WorkerRequestMap['ocr.getText']['result']> {
		return this.request('ocr.getText', { id, runNow }, runNow ? 20000 : 15000);
	}

	public async getOcrStatus(): Promise<WorkerRequestMap['ocr.status']['result']> {
		return this.request('ocr.status', {});
	}

	public destroy(): void {
		if (this._destroyed) return;
		this._destroyed = true;

		const reason = new Error('Bun worker destroyed');
		this.rejectAllPending(reason);
		this._readyReject?.(reason);
		this._readyResolve = null;
		this._readyReject = null;
		this.cleanupProcess();
	}

	private readNextStdoutLine(): void {
		const stdout = this._stdout;
		const cancellable = this._cancellable;
		if (!stdout || this._destroyed) return;

		stdout.read_line_async(GLib.PRIORITY_DEFAULT, cancellable).then(
			([bytes]) => {
				if (this._destroyed || this._stdout !== stdout) return;
				if (bytes === null) {
					this.handleProcessExit(new Error('Bun worker stdout closed unexpectedly'));
					return;
				}

				const line = this._decoder.decode(bytes);
				if (line.length > 0) this.handleLine(line);
				this.readNextStdoutLine();
			},
			(err) => {
				if (this._destroyed || this._stdout !== stdout) return;
				this.handleProcessExit(err instanceof Error ? err : new Error(String(err)));
			},
		);
	}

	private readNextStderrLine(): void {
		const stderr = this._stderr;
		const cancellable = this._cancellable;
		if (!stderr || this._destroyed) return;

		stderr.read_line_async(GLib.PRIORITY_DEFAULT, cancellable).then(
			([bytes]) => {
				if (this._destroyed || this._stderr !== stderr) return;
				if (bytes === null) return;

				const line = this._decoder.decode(bytes).trim();
				if (line.length > 0) this.ext.logger.warn('[BunWorker]', line);
				this.readNextStderrLine();
			},
			() => {
				// Ignore stderr read cancellation/close
			},
		);
	}

	private handleLine(line: string): void {
		let msg: WorkerResponse;
		try {
			msg = JSON.parse(line) as WorkerResponse;
		} catch (err) {
			this.ext.logger.error('Invalid JSON from Bun worker', err);
			return;
		}

		if ('event' in msg) {
			this._hasBeenReady = true;
			this._languages = msg.languages;
			this._readyReject = null;
			this._readyResolve?.();
			this._readyResolve = null;
			return;
		}

		const pending = this._pending.get(msg.id);
		if (!pending) return;

		this._pending.delete(msg.id);
		GLib.source_remove(pending.timeoutId);

		if (msg.ok) {
			pending.resolve(msg.result);
		} else {
			pending.reject(new Error(msg.error));
		}
	}

	private handleProcessExit(reason: Error): void {
		this._databaseNeedsRestore = this._lastDbPath !== undefined;
		this.rejectAllPending(reason);
		this._readyReject?.(reason);
		this._readyResolve = null;
		this._readyReject = null;
		this.cleanupProcess();

		if (!this._hasBeenReady && !this._destroyed && !this._disabled) {
			this._disabled = true;
			this.ext.fallbackToLocalHljs();
		}
	}

	private rejectRequest(id: number, err: Error): void {
		const pending = this._pending.get(id);
		if (!pending) return;

		this._pending.delete(id);
		GLib.source_remove(pending.timeoutId);
		pending.reject(err);
	}

	private rejectAllPending(err: Error): void {
		for (const pending of this._pending.values()) {
			GLib.source_remove(pending.timeoutId);
			pending.reject(err);
		}
		this._pending.clear();
	}

	private cleanupProcess(): void {
		this._cancellable?.cancel();
		this._cancellable = null;

		try {
			this._stdin?.close(null);
		} catch {
			// Ignore close error
		}
		this._stdin = null;
		this._stdout = null;
		this._stderr = null;

		if (this._process) {
			try {
				this._process.force_exit();
			} catch {
				// Ignore exit error
			}
			this._process = null;
		}
	}
}
