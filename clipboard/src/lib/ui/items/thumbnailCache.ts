import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

// Full PNG decodes can occupy the history worker for over a frame and retain large
// allocations in Shell. Only one temporary decoder serves the visible rows.
export async function loadThumbnail(root: string, path: string, size: number, token: Gio.Cancellable) {
	const script = GLib.build_filenamev([root, 'clipboard', 'scripts', 'thumbnail.js']);
	const process = Gio.Subprocess.new(['gjs', '-m', script, String(size)],
		Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
	const signal = token.connect(() => process.force_exit());
	try {
		const [png] = await process.communicate_utf8_async(path, token);
		return process.get_successful() && png ? new GLib.Bytes(GLib.base64_decode(png)) : null;
	} finally {
		if (signal) token.disconnect(signal);
	}
}

// Keep compressed pixels only. Each row owns its texture while visible.
export class ThumbnailCache {
	private readonly _entries = new Map<string, GLib.Bytes>();
	private _bytes = 0;

	constructor(private readonly _budget = 512 * 1024) {}

	get(key: string): Gio.BytesIcon | null {
		const bytes = this._entries.get(key);
		if (!bytes) return null;
		this._entries.delete(key);
		this._entries.set(key, bytes);
		return Gio.BytesIcon.new(bytes);
	}

	put(key: string, bytes: GLib.Bytes): void {
		this.remove(key);
		if (bytes.get_size() > this._budget) return;
		while (this._bytes + bytes.get_size() > this._budget || this._entries.size >= 128) {
			const oldest = this._entries.keys().next().value;
			if (oldest === undefined) break;
			this.remove(oldest);
		}
		this._entries.set(key, bytes);
		this._bytes += bytes.get_size();
	}

	remove(key: string): void {
		const bytes = this._entries.get(key);
		if (!bytes) return;
		this._entries.delete(key);
		this._bytes -= bytes.get_size();
	}

	clear(): void {
		this._entries.clear();
		this._bytes = 0;
	}
}
