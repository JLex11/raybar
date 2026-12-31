import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';

import type { ClipboardHost } from '../common/host.js';
import { ItemType } from '../common/constants.js';
import { ClipboardHistory } from '../common/settings.js';
import type { BunWorkerClient } from '../misc/bunWorker.js';
import type { WorkerEntryDto } from '../misc/bunWorkerProtocol.js';
import { ClipboardEntry, Database, Metadata } from './database.js';

function formatDatetime(datetime: GLib.DateTime): string {
	return datetime.to_utc()!.format('%Y-%m-%d %H:%M:%S')!;
}

function parseDatetime(value: string): GLib.DateTime {
	const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
	return GLib.DateTime.new_from_iso8601(iso, null) ?? GLib.DateTime.new_now_utc();
}

function dtoToEntry(dto: WorkerEntryDto): ClipboardEntry {
	return new ClipboardEntry(
		dto.id,
		dto.type,
		dto.content,
		dto.pinned,
		dto.tag,
		parseDatetime(dto.datetime),
		dto.metadata,
		dto.title,
	);
}

/**
 * Database backed by the persistent Bun AOT worker (bun:sqlite)
 */
export class BunSqliteDatabase implements Database {
	private readonly _path: string | null;
	private _initialEntries: ClipboardEntry[] | null = null;

	constructor(
		private ext: ClipboardHost,
		private worker: BunWorkerClient,
		file: Gio.File | null,
	) {
		this._path = file ? file.get_path() : null;
	}

	public async init(): Promise<void> {
		await this.worker.waitReady();
		const res = await this.worker.request('db.init', { path: this._path });
		this._initialEntries = res.entries.map(dtoToEntry);
		this.ext.logger.info('Opened Bun SQLite database connection');
	}

	public async clear(history: ClipboardHistory): Promise<number[]> {
		if (history === ClipboardHistory.KeepAll) {
			return [];
		}

		try {
			const res = await this.worker.request('db.clear', {
				keepPinnedAndTagged: history === ClipboardHistory.KeepPinnedAndTagged,
			});
			return res.deleted;
		} catch (err) {
			this.ext.logger.error('Failed to clear clipboard', err);
			return [];
		}
	}

	public async close(): Promise<void> {
		try {
			await this.worker.request('db.close', {}, 5000);
		} catch {
			// Ignore close errors during teardown
		}
	}

	public async entries(): Promise<ClipboardEntry[]> {
		if (this._initialEntries !== null) {
			const cached = this._initialEntries;
			this._initialEntries = null;
			return cached;
		}

		try {
			const res = await this.worker.request('db.entries', {});
			return res.entries.map(dtoToEntry);
		} catch (err) {
			this.ext.logger.error('Failed to get clipboard entries', err);
			return [];
		}
	}

	public async selectConflict(entry: ClipboardEntry | { type: ItemType; content: string }): Promise<number | null> {
		try {
			const res = await this.worker.request('db.selectConflict', {
				type: entry.type,
				content: entry.content,
			});
			return res.id;
		} catch (err) {
			this.ext.logger.error('Failed to select conflicting entry', err);
			return null;
		}
	}

	public async insert(
		type: ItemType,
		content: string,
		metadata: Metadata | null = null,
	): Promise<ClipboardEntry | null> {
		try {
			const datetime = formatDatetime(GLib.DateTime.new_now_utc());
			const res = await this.worker.request('db.insert', {
				type,
				content,
				metadata,
				datetime,
			});
			return res.entry ? dtoToEntry(res.entry) : null;
		} catch (err) {
			this.ext.logger.error('Failed to insert entry', err);
			return null;
		}
	}

	public async updateProperty<K extends Exclude<keyof ClipboardEntry, keyof GObject.Object | 'id'>>(
		entry: ClipboardEntry,
		property: K,
	): Promise<number> {
		try {
			let value: string | boolean | Metadata | null;
			if (property === 'datetime') {
				value = formatDatetime(entry.datetime);
			} else if (property === 'metadata') {
				value = entry.metadata;
			} else if (property === 'pinned') {
				value = entry.pinned;
			} else {
				value = (entry[property] as string | null) ?? null;
			}

			const res = await this.worker.request('db.updateProperty', {
				id: entry.id,
				property,
				value,
			});
			return res.conflictId;
		} catch (err) {
			this.ext.logger.error(`Failed to update property "${property}" for entry ${entry.id}`, err);
			return -1;
		}
	}

	public async delete(entry: ClipboardEntry): Promise<boolean> {
		try {
			const res = await this.worker.request('db.delete', { id: entry.id });
			return res.deleted;
		} catch (err) {
			this.ext.logger.error(`Failed to delete entry ${entry.id}`, err);
			return false;
		}
	}

	public async deleteOldest(offset: number, olderThanMinutes: number): Promise<number[]> {
		try {
			const res = await this.worker.request('db.deleteOldest', { offset, olderThanMinutes });
			return res.deleted;
		} catch (err) {
			this.ext.logger.error('Failed to delete oldest entries', err);
			return [];
		}
	}
}
