import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import type { ClipboardHost } from '../common/host.js';
import { ItemType, getDefaultDatabaseFile, getImagePreviewPath, getImagesPath } from '../common/constants.js';
import { ClipboardHistory, DatabaseBackend } from '../common/settings.js';
import { getLinkImagePath } from '../misc/link.js';
import { WorkerSqliteDatabase } from './workerSqlite.js';
import { ClipboardEntry, Database, GroupSubItem, Metadata } from './database.js';
import { JsonDatabase } from './json.js';
import { MemoryDatabase } from './memory.js';

export class ClipboardEntryTracker {
	private _imageReferences = new Map<string, number>();
	private _database: Database | undefined;
	private _entries: Map<number, ClipboardEntry> = new Map();
	private _signals = new Map<ClipboardEntry, number[]>();
	private _fromDefault: boolean = false;
	private _initializing: Promise<void> | undefined;
	private _destroyed: boolean = false;

	constructor(private ext: ClipboardHost) {}

	get shouldInit(): boolean {
		if (this._fromDefault) {
			this._fromDefault = false;
			return false;
		}

		return true;
	}

	init(): Promise<ClipboardEntry[]> {
		const loading = (this._initializing ?? Promise.resolve()).then(() => this.load()).catch((e) => {
			// Loading is aborted when the tracker is destroyed
			if (this._destroyed) return [];
			throw e;
		});
		this._initializing = loading.then(
			() => {},
			() => {},
		);
		return loading;
	}

	private async load(): Promise<ClipboardEntry[]> {
		// Switching files must not apply the logout retention policy to the old file.
		if (this._database) await this.close();
		this.throwIfDestroyed();

		const backend: DatabaseBackend = this.ext.settings.get_enum('database-backend');
		const file = this.getFile();
		const dir = file.get_parent()!;
		const fileName = file.get_basename()!.replace(/(\.db|\.json)$/, '');
		const dbFile = dir.get_child(`${fileName}.db`);
		const jsonFile = dir.get_child(`${fileName}.json`);

		// Default database strategy is as followed:
		// 1. (memory)  in-memory-database (deprecated) set to true
		// 2. (sqlite)  .db file exists
		// 3. (json)    .json file exists
		// 4. (sqlite)  sqlite backend can be loaded
		// 5. (json)    json backend can be loaded
		// 6. fallback to in-memory
		let entries: ClipboardEntry[] | null = null;
		if (backend === DatabaseBackend.Default) {
			this._fromDefault = true;
			if (this.ext.settings.get_boolean('in-memory-database')) {
				this.ext.logger.log('Set default database backend to in-memory');
				entries = await this.initMemory();
			} else if (dbFile.query_exists(null)) {
				entries = await this.initSqlite(dbFile, true);
				this.ext.settings.set_enum('database-backend', DatabaseBackend.Sqlite);
				this.ext.logger.log('Set default database backend to SQLite');
			} else if (jsonFile.query_exists(null)) {
				entries = await this.initJson(jsonFile);
				this.ext.settings.set_enum('database-backend', DatabaseBackend.Json);
				this.ext.logger.log('Set default database backend to JSON');
			} else {
				entries = await this.initSqlite(dbFile, false);
				if (entries !== null) {
					this.ext.settings.set_enum('database-backend', DatabaseBackend.Sqlite);
					this.ext.logger.log('Set default database backend to SQLite');
				} else {
					entries = await this.initJson(jsonFile);
					if (entries !== null) {
						this.ext.settings.set_enum('database-backend', DatabaseBackend.Json);
						this.ext.logger.log('Set default database backend to JSON');
					} else {
						entries = await this.initMemory();
						this.ext.settings.set_enum('database-backend', DatabaseBackend.Memory);
						this.ext.logger.log('Set default database backend to in-memory');
					}
				}
			}
		} else if (backend === DatabaseBackend.Sqlite) {
			entries = await this.initSqlite(dbFile, true);
		} else if (backend === DatabaseBackend.Json) {
			entries = await this.initJson(jsonFile);
		}

		// Fallback to in-memory
		entries ??= await this.initMemory();
		this.throwIfDestroyed();

		// Track all entries
		this.track(...entries);

		// Delete oldest entries
		await this.deleteOldest();
		this.throwIfDestroyed();

		return entries.filter((entry) => this._entries.has(entry.id));
	}

	private throwIfDestroyed(): void {
		if (this._destroyed) throw new Error('Clipboard entry tracker is destroyed');
	}

	private getFile(): Gio.File {
		// Check if DEBUG_SPOTLIGHT_CLIPBOARD_DBPATH is set
		const environment = GLib.get_environ();
		const debugPath = GLib.environ_getenv(environment, 'DEBUG_SPOTLIGHT_CLIPBOARD_DBPATH');
		if (debugPath) {
			this.ext.logger.log('Using debug database');
			return Gio.File.new_for_path(debugPath);
		}

		// Get database location or use default ${XDG_DATA_HOME}/${EXTENSION UUID}
		const location = this.ext.settings.get_string('database-location');
		return location ? Gio.File.new_for_path(location) : getDefaultDatabaseFile(this.ext, DatabaseBackend.Default);
	}

	private async initSqlite(file: Gio.File, showError: boolean): Promise<ClipboardEntry[] | null> {
		try {
			if (!this.ext.workerClient.isAvailable) throw new Error('Clipboard worker unavailable');
			this._database = new WorkerSqliteDatabase(this.ext, this.ext.workerClient, file);
			await this._database.init();
			this.throwIfDestroyed();
			return await this._database.entries();
		} catch (error) {
			this.throwIfDestroyed();
			this._database = undefined;
			this.ext.logger.error('SQLite worker unavailable', error);
			if (showError || file.query_exists(null)) {
				if (!this.ext.settings.get_boolean('disable-gda-warning')) {
					this.ext.notificationManager?.warning(
						_('Could not open SQLite history'),
						_('New items will stay in memory for this session. Check the database and the SQLite provider for libgda.'),
						[_('Disable Warning'), () => this.ext.settings.set_boolean('disable-gda-warning', true)],
					);
				}
				// Keep the selected database intact until its provider is available again.
				return this.initMemory();
			}
			return null;
		}
	}

	private async initJson(file: Gio.File | null): Promise<ClipboardEntry[] | null> {
		if (file === null) return await this.initMemory();

		try {
			this.ext.logger.log('Using JSON database');
			this._database = new JsonDatabase(this.ext, file);
			await this._database.init();
			this.throwIfDestroyed();
			return await this._database.entries();
		} catch (e) {
			// Do not let close() save a partially loaded database over the file
			if (this._destroyed) this._database = undefined;
			this.throwIfDestroyed();
			this.ext.logger.error('Failed to initialize JSON database', e);
			this.ext.notificationManager?.warning(_('Failed to load JSON'), _('Clipboard history will be disabled'));

			return null;
		}
	}

	private async initMemory(): Promise<ClipboardEntry[]> {
		this.ext.logger.log('Using in-memory database');

		this._database = new MemoryDatabase();
		await this._database.init();
		return [];
	}

	public async clear(history: ClipboardHistory | null = null) {
		if (!this._database) return;

		history ??= this.ext.settings.get_enum('clipboard-history');
		const deleted = await this._database.clear(history);
		deleted.forEach((id) => this.deleteFromDatabase(id));
	}

	public async destroy() {
		this._destroyed = true;
		// Closing a database that is still being opened makes the initialization fail
		await this._initializing;
		await this.close();
	}

	private async close() {
		for (const entry of this._entries.values()) this.untrack(entry);
		this._entries.clear();
		this._imageReferences.clear();
		await this._database?.close();
		this._database = undefined;
	}

	/**
	 * Inserts an entry into the database
	 * @param type The type of the entry
	 * @param content The content of the entry
	 * @param metadata The metadata of the entry
	 * @returns The inserted entry or null if the entry could not be inserted or is already tracked
	 */
	public async insert(
		type: ItemType,
		content: string,
		metadata: Metadata | null = null,
	): Promise<ClipboardEntry | null> {
		if (this._initializing) await this._initializing;
		if (this._destroyed) return null;
		const id = await this._database?.selectConflict({ type, content });
		if (id !== null && id !== undefined) {
			// Check if the entry is already tracked
			const trackedEntry = this._entries.get(id);
			if (trackedEntry) {
				trackedEntry.datetime = GLib.DateTime.new_now_utc();
				return null;
			}
		}

		const entry = await this._database?.insert(type, content, metadata);
		if (!entry) return null;

		// Start tracking it
		this.track(entry);

		// Also delete oldest entries
		await this.deleteOldest();

		return entry;
	}

	public checkOldest(): boolean {
		const M = this.ext.settings.get_int('history-time');
		if (M === 0) return false;

		const now = GLib.DateTime.new_now_utc();
		const olderThan = now.add_minutes(-M)!;

		for (const entry of this._entries.values()) {
			if (entry.pinned || entry.tag) continue;
			if (entry.datetime.compare(olderThan) < 0) return true;
		}

		return false;
	}

	public async deleteOldest() {
		const N = this.ext.settings.get_int('history-length');
		const M = this.ext.settings.get_int('history-time');
		const deleted = await this._database?.deleteOldest(N, M);
		if (deleted) deleted.forEach((id) => this.deleteFromDatabase(id));
	}

	private track(...entries: ClipboardEntry[]) {
		for (const entry of entries) {
			if (entry.type === ItemType.Image || entry.type === ItemType.Group) {
				for (const uri of this.imageUris(entry))
					this._imageReferences.set(uri, (this._imageReferences.get(uri) ?? 0) + 1);
			}
			this._signals.set(entry, [
				entry.connect('notify', this._onEntryNotify),
				entry.connect('delete', this._onEntryDelete),
			]);
			this._entries.set(entry.id, entry);
		}
	}

	private readonly _onEntryNotify = (source: GObject.Object, property: GObject.ParamSpec): void => {
		const entry = source as ClipboardEntry;
		switch (property.name) {
			case 'content':
				void this.updateContent(entry);
				break;
			case 'pinned':
			case 'tag':
			case 'datetime':
			case 'metadata':
			case 'title':
				void this._database?.updateProperty(entry, property.name);
		}
	};

	private readonly _onEntryDelete = (entry: ClipboardEntry): void => {
		void this.delete(entry);
	};

	private async updateContent(entry: ClipboardEntry): Promise<void> {
		const id = await this._database?.updateProperty(entry, 'content');
		if (!this._signals.has(entry)) return;
		if (id !== undefined && id >= 0) {
			entry.emit('delete');
			const conflicted = this._entries.get(id);
			if (conflicted) conflicted.datetime = entry.datetime;
		}
	}

	private untrack(entry: ClipboardEntry) {
		for (const id of this._signals.get(entry) ?? []) entry.disconnect(id);
		this._signals.delete(entry);
	}

	private *imageUris(entry: ClipboardEntry | GroupSubItem): Generator<string> {
		if (entry.type === ItemType.Image && entry.content) {
			yield Gio.File.new_for_uri(entry.content).get_uri();
		} else if (entry.type === ItemType.Group && entry.metadata && 'items' in entry.metadata) {
			for (const item of entry.metadata.items ?? []) yield* this.imageUris(item);
		}
	}

	private async delete(entry: ClipboardEntry) {
		this.untrack(entry);
		// A batch and its individual entries share the same image on disk.
		for (const uri of this.imageUris(entry)) {
			const count = this._imageReferences.get(uri);
			if (!count) continue;
			if (count > 1) {
				this._imageReferences.set(uri, count - 1);
				continue;
			}
			this._imageReferences.delete(uri);
			try {
				const file = Gio.File.new_for_uri(uri);
				const preview = getImagePreviewPath(this.ext, file);
				if (preview.query_exists(null)) {
					preview.delete(null);
				}
				if (file.get_parent()?.equal(getImagesPath(this.ext)) && file.query_exists(null)) {
					file.delete(null);
				}
			} catch {
				this.ext.logger.error('Failed to delete image');
			}
		}
		if (entry.type === ItemType.Link && entry.metadata) {
			// Delete thumbnail image
			const metadata: { image: string | null } = { image: null, ...entry.metadata };
			if (metadata.image) {
				try {
					const file = getLinkImagePath(this.ext, metadata.image);
					if (file?.query_exists(null)) {
						file.delete(null);
					}
				} catch {
					this.ext.logger.error('Failed to delete thumbnail image', metadata.image);
				}
			}
		}

		// Delete from database if not deleted already
		if (this._entries.has(entry.id)) {
			this._entries.delete(entry.id);
			await this._database?.delete(entry);
		}
	}

	private deleteFromDatabase(id: number) {
		const entry = this._entries.get(id);
		if (entry) {
			this._entries.delete(id);
			entry.emit('delete');
		}
	}
}
