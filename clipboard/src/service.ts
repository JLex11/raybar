import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import { ConsoleLike, Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import type { HLJSApi } from 'highlight.js';
import type { LanguageFn } from 'highlight.js';

import { getDataPath, getHljsLanguages, getHljsPath } from './lib/common/constants.js';
import { DbusService } from './lib/common/dbus.js';
import { ClipboardHistory, ClipboardSettings, migrateSettings } from './lib/common/settings.js';
import { SoundManager, tryCreateSoundManager } from './lib/common/sound.js';
import { ClipboardEntry } from './lib/database/database.js';
import { ClipboardEntryTracker } from './lib/database/entryTracker.js';
import { BunWorkerClient } from './lib/misc/bunWorker.js';
import { ClipboardManager } from './lib/misc/clipboard.js';
import { MediaProbe } from './lib/misc/mediaProbe.js';
import { NotificationManager } from './lib/misc/notifications.js';
import { ShortcutManager } from './lib/misc/shortcuts.js';
import { ThemeManager } from './lib/misc/theme.js';
import { ClipboardDialog } from './lib/ui/clipboardDialog.js';
import { ClipboardIndicator } from './lib/ui/indicator.js';

export default class ClipboardService extends Extension {
	public settings!: ClipboardSettings;
	public logger!: ConsoleLike;

	public mediaProbe!: MediaProbe;
	public bunWorker!: BunWorkerClient;

	public hljs: HLJSApi | null | undefined;
	private hljsMonitor: Gio.FileMonitor | undefined;
	private hljsLanguages: Map<string, boolean> | undefined;
	private hljsCallbacks: (() => void)[] | undefined;

	public themeManager: ThemeManager | undefined;

	public clipboardDialog: ClipboardDialog | undefined;
	private indicator: ClipboardIndicator | undefined;

	private dbus: DbusService | undefined;

	public notificationManager: NotificationManager | undefined;
	private soundManager: SoundManager | undefined;

	public shortcutsManager: ShortcutManager | undefined;

	private entryTracker: ClipboardEntryTracker | undefined;
	private historyTimeoutId: number = -1;
	private updateHistory: boolean = false;

	public clipboardManager: ClipboardManager | undefined;
	public ready!: Promise<void>;
	public closed = Promise.resolve();

	override enable() {
		this.settings = this.getSettings();
		migrateSettings(this.settings);

		this.logger = this.getLogger?.() ?? console;
		const error = this.logger.error.bind(this.logger);

		// Workers
		this.mediaProbe = new MediaProbe(this);
		this.bunWorker = new BunWorkerClient(this);

		// Highlight.js fallback when Bun AOT worker is unavailable
		if (!this.bunWorker.isAvailable || !this.bunWorker.start()) {
			this.initHljs().catch(error);
		}

		// Theme
		this.themeManager = new ThemeManager(this);

		// UI
		this.clipboardDialog = new ClipboardDialog(this);
		this.clipboardDialog.connectObject(
			'notify::opened',
			async () => {
				// Update the history when the dialog is closed and an update was scheduled while the dialog was open
				if (!this.clipboardDialog?.opened && this.updateHistory) {
					await this.entryTracker?.deleteOldest();
				}
			},
			'copy',
			async (_: unknown, entry: ClipboardEntry) => {
				await this.clipboardManager?.copyEntry(entry);
				this.indicator?.showEntry(entry);
			},
			'paste',
			async (_: unknown, entry: ClipboardEntry) => {
				await this.clipboardManager?.pasteEntry(entry);
				this.indicator?.showEntry(entry);
			},
			'paste-batch',
			async (_: unknown, entries: ClipboardEntry[]) => {
				await this.clipboardManager?.pasteEntries(entries);
			},
			'group-batch',
			async (_: unknown, entries: ClipboardEntry[]) => {
				await this.clipboardManager?.createGroupFromEntries(entries);
			},
			'modal-released',
			() => this.clipboardManager?.onModalReleased(),
			'clear-history',
			(_: unknown, history: ClipboardHistory) => this.entryTracker?.clear(history),
			this,
		);

		this.indicator = new ClipboardIndicator(this);
		this.indicator.connectObject(
			'open-dialog',
			() => this.clipboardDialog?.open(),
			'toggle-batch-copy',
			() => this.clipboardManager?.toggleBatchRecording(),
			'clear-history',
			(_: unknown, history: ClipboardHistory) => this.entryTracker?.clear(history),
			this,
		);

		// DBus
		this.dbus = new DbusService(super.getSettings().get_string('previous-clipboard-interface'));
		this.dbus.connectObject(
			'toggle',
			() => this.clipboardDialog?.toggle(),
			'show',
			() => this.clipboardDialog?.open(),
			'hide',
			() => this.clipboardDialog?.close(),
			'clear-history',
			(_: unknown, history: ClipboardHistory | -1) => this.entryTracker?.clear(history === -1 ? null : history),
			this,
		);

		// Feedback
		this.notificationManager = new NotificationManager(this);
		const settings = this.settings;
		tryCreateSoundManager(this)
			.then((soundManager) => {
				// The extension may have been disabled in the meantime
				if (settings === this.settings) this.soundManager = soundManager ?? undefined;
				else soundManager?.destroy();
			})
			.catch(error);

		// Shortcuts
		this.shortcutsManager = new ShortcutManager(this, this.clipboardDialog);
		this.shortcutsManager.connectObject(
			'open-clipboard-dialog',
			() => this.clipboardDialog?.dialogShortcut(),
			'open-emoji-picker',
			() => this.clipboardDialog?.openInMode('emoji'),
			'toggle-incognito-mode',
			() => this.indicator?.toggleIncognito(),
			'toggle-batch-copy',
			() => this.clipboardManager?.toggleBatchRecording(),
			'cycle-next',
			async () => {
				const entry = this.clipboardDialog?.cycleEntry(1);
				if (!entry) return;
				await this.clipboardManager?.copyEntry(entry, false);
				this.indicator?.showEntry(entry);
				this.notificationManager?.notification(entry);
			},
			'cycle-previous',
			async () => {
				const entry = this.clipboardDialog?.cycleEntry(-1);
				if (!entry) return;
				await this.clipboardManager?.copyEntry(entry, false);
				this.indicator?.showEntry(entry);
				this.notificationManager?.notification(entry);
			},
			this,
		);

		// Database
		this.entryTracker = new ClipboardEntryTracker(this);
		this.ready = this.initEntryTracker();
		this.ready.catch(error);
		this.initHistoryTimeout().catch(error);

		this.settings.connectObject(
			'changed::database-location',
			this.initEntryTracker.bind(this),
			'changed::database-backend',
			this.initEntryTracker.bind(this),
			'changed::history-time',
			this.initHistoryTimeout.bind(this),
			this,
		);

		// Clipboard Manager
		this.clipboardManager = new ClipboardManager(this, this.entryTracker);
		this.clipboardManager.connectObject(
			'clipboard',
			(_: unknown, entry: ClipboardEntry) => {
				this.clipboardDialog?.addEntry(entry);
				this.indicator?.showEntry(entry);
				this.indicator?.animate();
				this.notificationManager?.notification(entry);
				this.soundManager?.playSound();
			},
			'text',
			(_: unknown, text: string) => {
				this.indicator?.showText(text);
				this.indicator?.animate();
				this.notificationManager?.textNotification(text);
				this.soundManager?.playSound();
			},
			'image',
			(_: unknown, image: Uint8Array, width: number, height: number) => {
				this.indicator?.showImageBytes(image);
				this.indicator?.animate();
				this.notificationManager?.imageNotification(image, width, height);
				this.soundManager?.playSound();
			},
			'batch-recording-changed',
			(_: unknown, recording: boolean, count: number) => {
				this.indicator?.setBatchRecording(recording, count);
			},
			this,
		);
	}

	public fallbackToLocalHljs(): void {
		if (!this.hljs) {
			this.initHljs().catch(this.logger.error.bind(this.logger));
		}
	}

	private async initHljs() {
		if (this.hljs) return;

		const hljsPath = getHljsPath(this);
		try {
			const hljs = (await import(hljsPath.get_uri())) as { default: HLJSApi };
			this.hljs = hljs.default;

			// Disable file monitor
			this.hljsMonitor?.cancel();
			this.hljsMonitor = undefined;

			// Initialize extra languages
			await this.loadHljsLanguages();

			// Notify dependents
			this.hljsCallbacks?.forEach((fn) => fn());
			this.hljsCallbacks = undefined;
		} catch {
			this.hljs = null;

			// Automatically load highlight.js
			if (!this.hljsMonitor) {
				this.hljsMonitor = hljsPath.monitor(Gio.FileMonitorFlags.NONE, null);
				this.hljsMonitor.connectObject(
					'changed',
					async (_monitor: unknown, _file: unknown, _otherFile: unknown, eventType: Gio.FileMonitorEvent) => {
						if (eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT) {
							await this.initHljs();
						}
					},
					this,
				);
			}
		}
	}

	private async loadHljsLanguages() {
		this.hljsLanguages ??= new Map<string, boolean>();

		if (!this.hljsMonitor) {
			const path = getDataPath(this).get_child('languages');
			this.hljsMonitor = path.monitor_directory(Gio.FileMonitorFlags.NONE, null);
			this.hljsMonitor.connectObject(
				'changed',
				async (_monitor: unknown, _file: unknown, _otherFile: unknown, eventType: Gio.FileMonitorEvent) => {
					if (
						eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
						eventType === Gio.FileMonitorEvent.DELETED
					) {
						await this.loadHljsLanguages();
					}
				},
				this,
			);
		}

		const languages = getHljsLanguages(this);
		await Promise.all(
			languages.map(async ([name, _language, _hash, path]) => {
				const enabled = this.hljsLanguages?.get(name) ?? false;

				if (!path.query_exists(null)) {
					if (enabled) {
						this.hljs?.unregisterLanguage(name);
						this.hljsLanguages?.set(name, false);
					}
					return;
				}

				if (enabled) return;

				try {
					const language = (await import(path.get_uri())) as { default: LanguageFn };
					this.hljs?.registerLanguage(name, language.default);
					this.hljsLanguages?.set(name, true);
				} catch {
					this.logger.error(`Failed to register language "${name}"`);
				}
			}),
		);
	}

	public connectHljsInit(fn: () => void) {
		if (this.hljs != null) return;

		this.hljsCallbacks ??= [];
		this.hljsCallbacks.push(fn);
		return () => {
			const index = this.hljsCallbacks?.indexOf(fn) ?? -1;
			if (index >= 0) this.hljsCallbacks!.splice(index, 1);
		};
	}

	private async initEntryTracker() {
		const entryTracker = this.entryTracker;
		if (!entryTracker || !entryTracker.shouldInit) return;

		this.clipboardDialog?.clearEntries();
		const entries = await entryTracker.init();
		// The extension may have been disabled in the meantime
		if (entryTracker !== this.entryTracker) return;

		for (const entry of entries) {
			this.clipboardDialog?.addEntry(entry);
		}
	}

	private async initHistoryTimeout() {
		if (this.historyTimeoutId >= 0) GLib.source_remove(this.historyTimeoutId);

		const historyTime = this.settings?.get_int('history-time');
		if (historyTime === undefined || historyTime === 0) return;

		const entryTracker = this.entryTracker;
		await entryTracker?.deleteOldest();
		// The extension may have been disabled in the meantime
		if (entryTracker !== this.entryTracker) return;

		this.historyTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
			// Do not update the history if the dialog is open
			this.updateHistory = this.clipboardDialog?.opened ?? false;
			if (this.updateHistory) return GLib.SOURCE_CONTINUE;

			if (this.entryTracker?.checkOldest()) {
				this.entryTracker?.deleteOldest().catch(this.logger.error.bind(this.logger));
			}

			return GLib.SOURCE_CONTINUE;
		});
	}

	override disable() {
		// UI
		this.clipboardDialog?.disconnectObject(this);
		this.clipboardDialog?.destroy();
		this.indicator?.disconnectObject(this);
		this.indicator?.destroy();
		this.clipboardDialog = undefined;
		this.indicator = undefined;

		// Highlight.js
		this.hljs = undefined;
		this.hljsMonitor?.disconnectObject(this);
		this.hljsMonitor?.cancel();
		this.hljsMonitor = undefined;
		this.hljsLanguages = undefined;
		this.hljsCallbacks = undefined;

		// Theme
		this.themeManager?.destroy();
		this.themeManager = undefined;

		// DBus
		this.dbus?.disconnectObject(this);
		this.dbus?.destroy();
		this.dbus = undefined;

		// Feedback
		this.notificationManager = undefined;
		this.soundManager?.destroy();
		this.soundManager = undefined;

		// Shortcuts
		this.shortcutsManager?.disconnectObject(this);
		this.shortcutsManager?.destroy();
		this.shortcutsManager = undefined;

		// Database
		const error = this.logger?.error.bind(this.logger) ?? console.error;
		const worker = this.bunWorker;
		this.bunWorker = undefined!;
		const tracker = this.entryTracker;
		this.entryTracker = undefined;
		if (tracker) {
			this.closed = tracker
				.destroy()
				.catch(error)
				.finally(() => worker?.destroy());
		} else {
			worker?.destroy();
		}

		if (this.historyTimeoutId >= 0) GLib.source_remove(this.historyTimeoutId);
		this.historyTimeoutId = -1;

		// Clipboard Manager
		this.clipboardManager?.disconnectObject(this);
		this.clipboardManager?.destroy();
		this.clipboardManager = undefined;

		// Workers
		this.mediaProbe?.destroy();
		this.mediaProbe = undefined!;

		// Globals
		this.settings?.disconnectObject(this);
		this.settings = undefined!;
	}

	override getSettings(schema = 'org.gnome.shell.extensions.spotlight.clipboard'): Gio.Settings & ClipboardSettings {
		return super.getSettings(schema) as Gio.Settings & ClipboardSettings;
	}
}
