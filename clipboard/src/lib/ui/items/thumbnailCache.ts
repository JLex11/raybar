import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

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

	private remove(key: string): void {
		const bytes = this._entries.get(key);
		if (!bytes) return;
		this._entries.delete(key);
		this._bytes -= bytes.get_size();
	}

	retain(keys: Set<string>): void {
		for (const key of this._entries.keys()) {
			if (!keys.has(key)) this.remove(key);
		}
	}

	clear(): void {
		this._entries.clear();
		this._bytes = 0;
	}
}
