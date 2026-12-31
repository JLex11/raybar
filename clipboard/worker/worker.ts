import { Database } from 'bun:sqlite';
import hljs from 'highlight.js/lib/common';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

import { detectCode, splitTerminalPrompt } from '../src/lib/common/codeDetection.js';
import type { ItemType, Tag } from '../src/lib/common/constants.js';
import type { Language, LinkMetadata, Metadata } from '../src/lib/database/database.js';
import type {
	EmojiResultItem,
	PickerMode,
	SearchSnippet,
	UpdateableProperty,
	WorkerEntryDto,
	WorkerOp,
	WorkerRequest,
	WorkerRequestMap,
	WorkerResponse,
} from '../src/lib/misc/bunWorkerProtocol.js';
import {
	buildSearchSnippet,
	matchesLanguage,
	parseSearchQuery,
} from '../src/lib/misc/searchParser.js';
import { EMOJI_DATA, type EmojiTuple } from './emojiData.js';
import { KAOMOJI_DATA, type KaomojiTuple } from './kaomojiData.js';
import { Colors, applyTheme, escapeMarkup } from './themeMap.js';

const DATABASE_VERSION = 7;

const HIGHLIGHT_CACHE_MAX_ENTRIES = 256;
const HIGHLIGHT_CACHE_MAX_CODE_LEN = 32768;
const HIGHLIGHT_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const IMAGE_HEADER_MAX_BYTES = 65536;

interface HighlightCacheEntry {
	code: string;
	markup: string;
	language: Language | null;
	size: number;
}

const highlightCache = new Map<string, HighlightCacheEntry>();
let highlightCacheBytes = 0;

const ALLOWED_UPDATE_COLUMNS = new Set<UpdateableProperty>([
	'type',
	'content',
	'pinned',
	'tag',
	'datetime',
	'metadata',
	'title',
]);

interface RawRow {
	id: number;
	type: string;
	content: string;
	pinned: number;
	tag: string | null;
	datetime: string;
	metadata: string | null;
	title: string | null;
}

const availableLanguages: Language[] = hljs
	.listLanguages()
	.map((id) => ({
		id,
		name: hljs.getLanguage(id)?.name ?? id,
	}))
	.sort((a, b) => a.name.localeCompare(b.name));

let db: Database | null = null;

function formatLanguage(id: string): Language {
	const name = hljs.getLanguage(id)?.name ?? id;
	return { id, name: id.length < name.length - 3 ? id.charAt(0) + id.slice(1) : name };
}

function rowToDto(row: RawRow): WorkerEntryDto {
	let metadata: Metadata | null = null;
	if (row.metadata) {
		try {
			const parsed = JSON.parse(row.metadata) as object | null;
			if (parsed) metadata = parsed as Metadata;
		} catch {
			// Ignore malformed metadata JSON
		}
	}

	return {
		id: row.id,
		type: row.type as ItemType,
		content: row.content,
		pinned: Boolean(row.pinned),
		tag: (row.tag as Tag | null) ?? null,
		datetime: row.datetime,
		metadata,
		title: row.title ?? '',
	};
}

function requireDb(): Database {
	if (!db) throw new Error('Database is not initialized');
	return db;
}

function getEntries(): WorkerEntryDto[] {
	const database = requireDb();
	const rows = database
		.query<RawRow, []>(
			'SELECT id, type, content, pinned, tag, datetime, metadata, title FROM clipboard ORDER BY datetime DESC',
		)
		.all();
	return rows.map(rowToDto);
}

function selectConflict(type: ItemType, content: string): number | null {
	const database = requireDb();
	const row = database
		.query<{ id: number }, [string, string]>('SELECT id FROM clipboard WHERE type = ? AND content = ? LIMIT 1')
		.get(type, content);
	return row ? row.id : null;
}

function initDb({ path, skipEntries }: WorkerRequestMap['db.init']['params']): { entries: WorkerEntryDto[] } {
	if (db) {
		db.close();
		db = null;
	}

	if (path !== null) {
		mkdirSync(dirname(path), { recursive: true });
	}

	const database = new Database(path ?? ':memory:', { create: true });
	db = database;
	database.run('PRAGMA busy_timeout = 5000;');

	const existingTables = database
		.query<{ count: number }, []>("SELECT COUNT(*) as count FROM sqlite_master WHERE type = 'table'")
		.get();
	if ((existingTables?.count ?? 0) === 0) {
		database.run('PRAGMA auto_vacuum = INCREMENTAL;');
	}

	database.run(`
		CREATE TABLE IF NOT EXISTS 'clipboard_version' (
			'id'      integer PRIMARY KEY CHECK (id = 1),
			'version' integer
		);
	`);

	const versionRow = database.query<{ version: number }, []>('SELECT version FROM clipboard_version LIMIT 1').get();
	let version = 0;
	if (versionRow) {
		version = versionRow.version;
	} else {
		database.run('INSERT OR IGNORE INTO clipboard_version (id, version) VALUES (1, 0);');
	}

	// Backup legacy libgda database before enabling WAL or migrating backslashes
	const alreadyBackedUp = path !== null && existsSync(`${path}.bak-gda`);
	if (version === 2 && path !== null && existsSync(path) && !alreadyBackedUp) {
		copyFileSync(path, `${path}.bak-gda`);
	}

	database.run('PRAGMA journal_mode = WAL;');
	database.run('PRAGMA synchronous = NORMAL;');

	switch (version) {
		case 0: {
			database.run(`
				CREATE TABLE IF NOT EXISTS 'clipboard' (
					'id'       integer   NOT NULL UNIQUE PRIMARY KEY AUTOINCREMENT,
					'type'     text      NOT NULL,
					'content'  text      NOT NULL,
					'pinned'   boolean   NOT NULL,
					'tag'      text,
					'datetime' timestamp NOT NULL,
					'metadata' text,
					UNIQUE ('type', 'content')
				);
			`);
		}
		/* falls through */
		case 1: {
			try {
				database.run("ALTER TABLE 'clipboard' ADD COLUMN 'title' text;");
			} catch {
				// Column may already exist
			}
		}
		/* falls through */
		case 2: {
			if (alreadyBackedUp) break;

			const rows = database
				.query<{ id: number; type: string; content: string }, [string]>(
					'SELECT id, type, content FROM clipboard WHERE instr(content, ?) > 0',
				)
				.all('\\\\');

			if (rows.length > 0) {
				const findConflict = database.query<{ id: number }, [string, string, number]>(
					'SELECT id FROM clipboard WHERE type = ? AND content = ? AND id != ? LIMIT 1',
				);
				const deleteRow = database.query<void, [number]>('DELETE FROM clipboard WHERE id = ?');
				const updateRow = database.query<void, [string, number]>(
					'UPDATE clipboard SET content = ? WHERE id = ?',
				);

				const migrate = database.transaction(() => {
					for (const row of rows) {
						const unescaped = row.content.replace(/\\\\/g, '\\');
						if (unescaped === row.content) continue;
						const conflict = findConflict.get(row.type, unescaped, row.id);
						if (conflict) {
							deleteRow.run(row.id);
						} else {
							updateRow.run(unescaped, row.id);
						}
					}
				});
				migrate();
			}
		}
		/* falls through */
		case 3: {
			database.run(`
				CREATE VIRTUAL TABLE IF NOT EXISTS clipboard_fts USING fts5(
					content,
					title,
					metadata,
					content='clipboard',
					content_rowid='id',
					tokenize='trigram case_sensitive 0'
				);
				CREATE TRIGGER IF NOT EXISTS clipboard_ai AFTER INSERT ON clipboard BEGIN
					INSERT INTO clipboard_fts(rowid, content, title, metadata)
					VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, ''));
				END;
				CREATE TRIGGER IF NOT EXISTS clipboard_ad AFTER DELETE ON clipboard BEGIN
					INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata)
					VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, ''));
				END;
				CREATE TRIGGER IF NOT EXISTS clipboard_au AFTER UPDATE ON clipboard BEGIN
					INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata)
					VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, ''));
					INSERT INTO clipboard_fts(rowid, content, title, metadata)
					VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, ''));
				END;
				INSERT INTO clipboard_fts(clipboard_fts) VALUES('rebuild');
			`);
		}
		/* falls through */
		case 4: {
			database.run(`
				CREATE TABLE IF NOT EXISTS 'emoji_usage' (
					'char'      text    NOT NULL PRIMARY KEY,
					'kind'      text    NOT NULL,
					'count'     integer NOT NULL DEFAULT 1,
					'last_used' integer NOT NULL
				);
				CREATE INDEX IF NOT EXISTS idx_emoji_usage_kind ON emoji_usage (kind, last_used DESC);
			`);
		}
	}

	if (version < DATABASE_VERSION) {
		database.transaction(() => {
			if (version === 6) {
				// The derived image index has its own delete trigger on the history table.
				database.run(`
					DROP TRIGGER IF EXISTS clipboard_ad_ocr;
					DROP TABLE IF EXISTS image_ocr_fts;
					DROP TABLE IF EXISTS image_ocr;
				`);
			}
			database.query('UPDATE clipboard_version SET version = ? WHERE id = 1').run(DATABASE_VERSION);
		})();
	}

	return { entries: skipEntries ? [] : getEntries() };
}

function insertEntry(params: WorkerRequestMap['db.insert']['params']): WorkerRequestMap['db.insert']['result'] {
	const database = requireDb();
	const metadataJson = params.metadata ? JSON.stringify(params.metadata) : null;
	const stmt = database.query<{ id: number }, [string, string, number, string, string | null]>(
		'INSERT INTO clipboard (type, content, pinned, datetime, metadata) VALUES (?, ?, ?, ?, ?) RETURNING id',
	);
	const row = stmt.get(params.type, params.content, 0, params.datetime, metadataJson);
	if (!row) return { entry: null };

	return {
		entry: {
			id: row.id,
			type: params.type,
			content: params.content,
			pinned: false,
			tag: null,
			datetime: params.datetime,
			metadata: params.metadata,
			title: '',
		},
	};
}

function updateProperty(
	params: WorkerRequestMap['db.updateProperty']['params'],
): WorkerRequestMap['db.updateProperty']['result'] {
	const database = requireDb();
	const { id, property, value } = params;
	if (!ALLOWED_UPDATE_COLUMNS.has(property)) {
		throw new Error(`Invalid update column: ${property}`);
	}

	let sqlValue: string | number | null;
	if (property === 'pinned') {
		sqlValue = value ? 1 : 0;
	} else if (property === 'metadata') {
		sqlValue = value === null ? null : JSON.stringify(value);
	} else if (property === 'tag') {
		sqlValue = value === '' ? null : ((value as string | null) ?? null);
	} else {
		sqlValue = (value as string | null) ?? null;
	}

	try {
		database.query(`UPDATE clipboard SET "${property}" = ? WHERE id = ?`).run(sqlValue, id);
		return { conflictId: -1 };
	} catch (err) {
		const message = String(err);
		if (message.includes('UNIQUE') && (property === 'type' || property === 'content')) {
			const current = database
				.query<{ type: ItemType; content: string }, [number]>(
					'SELECT type, content FROM clipboard WHERE id = ? LIMIT 1',
				)
				.get(id);
			if (current) {
				const checkType = property === 'type' ? (sqlValue as ItemType) : current.type;
				const checkContent = property === 'content' ? (sqlValue as string) : current.content;
				const conflictId = selectConflict(checkType, checkContent);
				return { conflictId: conflictId ?? -1 };
			}
		}
		throw err;
	}
}

function deleteOldest(
	params: WorkerRequestMap['db.deleteOldest']['params'],
): WorkerRequestMap['db.deleteOldest']['result'] {
	const database = requireDb();
	const { offset, olderThanMinutes } = params;

	let rows: { id: number }[];
	if (olderThanMinutes > 0) {
		rows = database
			.query<{ id: number }, [number, string]>(
				`DELETE FROM clipboard WHERE id IN (
					SELECT id FROM (
						SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL)
						ORDER BY datetime DESC LIMIT -1 OFFSET ?
					)
					UNION
					SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL)
						AND datetime < datetime('now', ?)
				) RETURNING id`,
			)
			.all(offset, `-${olderThanMinutes} minutes`);
	} else {
		rows = database
			.query<{ id: number }, [number]>(
				`DELETE FROM clipboard WHERE id IN (
					SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL)
					ORDER BY datetime DESC LIMIT -1 OFFSET ?
				) RETURNING id`,
			)
			.all(offset);
	}

	if (rows.length > 0) {
		database.run('PRAGMA incremental_vacuum(64);');
	}

	return { deleted: rows.map((r) => r.id) };
}

function clearDb(params: WorkerRequestMap['db.clear']['params']): WorkerRequestMap['db.clear']['result'] {
	const database = requireDb();
	const rows = params.keepPinnedAndTagged
		? database
				.query<{ id: number }, []>(
					'DELETE FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL) RETURNING id',
				)
				.all()
		: database.query<{ id: number }, []>('DELETE FROM clipboard RETURNING id').all();

	if (rows.length > 0) {
		database.run('PRAGMA incremental_vacuum(64);');
	}

	return { deleted: rows.map((r) => r.id) };
}

function getSearchableTexts(
	type: string,
	content: string,
	title: string,
	metadata: Metadata | null,
): string[] {
	if (type === 'Image') return title ? [title] : [];

	const texts: string[] = [content];
	if (title) texts.push(title);

	if (type === 'Link' && metadata) {
		const linkMeta = metadata as Partial<LinkMetadata>;
		if (linkMeta.title) texts.push(linkMeta.title);
		if (linkMeta.description) texts.push(linkMeta.description);
	}

	return texts;
}

function searchEntries(params: WorkerRequestMap['db.search']['params']): WorkerRequestMap['db.search']['result'] {
	const database = requireDb();
	const parsed = parseSearchQuery(params.query);
	const empty: WorkerRequestMap['db.search']['result'] = { ids: [], snippets: {} };

	const pinned = params.pinned || parsed.pinned;
	const excludePinned = params.excludePinned || parsed.excludePinned;
	if (pinned && excludePinned) return empty;

	if (params.tag !== null && parsed.tag !== null && params.tag !== parsed.tag) return empty;
	const tag = params.tag ?? parsed.tag;
	const excludeTagged = params.excludeTagged || parsed.excludeTagged;
	if (tag !== null && excludeTagged) return empty;

	if (params.type !== null && parsed.type !== null && params.type !== parsed.type) return empty;
	let type = params.type ?? parsed.type;
	if (parsed.lang !== null) {
		if (type !== null && type !== 'Code') return empty;
		type = 'Code';
	}

	const clauses: string[] = [];
	const bindings: (string | number)[] = [];

	if (pinned) {
		clauses.push('c.pinned = 1');
	} else if (excludePinned) {
		clauses.push('c.pinned = 0');
	}

	if (tag !== null) {
		clauses.push('c.tag = ?');
		bindings.push(tag);
	} else if (excludeTagged) {
		clauses.push('c.tag IS NULL');
	}

	if (type !== null) {
		clauses.push('c.type = ?');
		bindings.push(type);
	}

	for (const term of parsed.terms) {
		if (term.length >= 3) {
			const phrase = `"${term.replaceAll('"', '""')}"`;
			const contentTitleExpr = `{content title} : ${phrase}`;
			clauses.push(`(
				(c.type = 'Link' AND c.id IN (SELECT rowid FROM clipboard_fts WHERE clipboard_fts MATCH ?))
				OR (c.type = 'Image' AND c.id IN (SELECT rowid FROM clipboard_fts WHERE title MATCH ?))
				OR (c.type NOT IN ('Link', 'Image') AND c.id IN (SELECT rowid FROM clipboard_fts WHERE clipboard_fts MATCH ?))
			)`);
			bindings.push(phrase, phrase, contentTitleExpr);
		} else if (term.length > 0) {
			clauses.push(`(
				instr(lower(COALESCE(c.title, '')), lower(?)) > 0
				OR (c.type != 'Image' AND instr(lower(c.content), lower(?)) > 0)
				OR (c.type = 'Link' AND instr(lower(COALESCE(c.metadata, '')), lower(?)) > 0)
			)`);
			bindings.push(term, term, term);
		}
	}

	const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
	const needsRowData = parsed.lang !== null || parsed.regexes.length > 0 || parsed.hasTextCriteria;

	if (!needsRowData) {
		const rows = database
			.query<{ id: number }, (string | number)[]>(
				`SELECT c.id FROM clipboard c ${whereSql} ORDER BY c.datetime DESC`,
			)
			.all(...bindings);
		return { ids: rows.map((r) => r.id), snippets: {} };
	}

	const compiledRegexes = parsed.regexes.map((r) => new RegExp(r.pattern, r.flags));
	const rows = database
		.query<
			{
				id: number;
				type: string;
				content: string;
				title: string | null;
				metadata: string | null;
			},
			(string | number)[]
		>(
			`SELECT c.id, c.type, c.content, c.title, c.metadata
			 FROM clipboard c
			 ${whereSql}
			 ORDER BY c.datetime DESC`,
		)
		.all(...bindings);

	const ids: number[] = [];
	const snippets: Record<number, SearchSnippet> = {};

	for (const row of rows) {
		let metadata: Metadata | null = null;
		if (row.metadata) {
			try {
				const parsedMeta = JSON.parse(row.metadata) as object | null;
				if (parsedMeta) metadata = parsedMeta as Metadata;
			} catch {
				// Ignore malformed metadata JSON
			}
		}

		if (parsed.lang !== null && !matchesLanguage(metadata, parsed.lang)) {
			continue;
		}

		if (compiledRegexes.length > 0) {
			const texts = getSearchableTexts(row.type, row.content, row.title ?? '', metadata);
			const allMatch = compiledRegexes.every((re) => texts.some((t) => re.test(t)));
			if (!allMatch) continue;
		}

		ids.push(row.id);

		if (parsed.hasTextCriteria && (row.type === 'Text' || row.type === 'Code')) {
			const snippet = buildSearchSnippet(row.content, parsed);
			if (snippet) snippets[row.id] = snippet;
		}
	}

	return { ids, snippets };
}

function detectLanguage(code: string): Language | null {
	return detectCode(code, hljs);
}

function highlightCode(code: string, language: string | null, light: boolean) {
	const cacheKey = `${light ? 'L' : 'D'}:${language ?? 'auto'}:${code.length}:${Bun.hash(code).toString(36)}`;

	const cached = highlightCache.get(cacheKey);
	if (cached && cached.code === code) {
		highlightCache.delete(cacheKey);
		highlightCache.set(cacheKey, cached);
		return { markup: cached.markup, language: cached.language };
	}

	let markup: string;
	let detectedLanguage: Language | null = null;

	if (language === 'shell') {
		const outputColor = light ? Colors['dark_2'] : Colors['light_6'];
		const promptColor = light ? Colors['green_7'] : Colors['green_1'];
		const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
		markup = code
			.split('\n')
			.map((line) => {
				const prompt = splitTerminalPrompt(line);
				if (!prompt) {
					return `<span fgcolor="${outputColor}">${escapeMarkup(line)}</span>`;
				}

				const [prefix, command] = prompt;
				const highlighted = hljs.getLanguage('bash')
					? applyTheme(light, hljs.highlight(command, { language: 'bash' }).value)
					: escapeMarkup(command);
				return `<span fgcolor="${promptColor}">${escapeMarkup(prefix)}</span><span fgcolor="${cmdColor}">${highlighted}</span>`;
			})
			.join('\n');
	} else {
		const lang = language && hljs.getLanguage(language) != null ? language : null;
		const result = lang ? hljs.highlight(code, { language: lang }) : hljs.highlightAuto(code);
		markup = applyTheme(light, result.value);
		detectedLanguage = !lang && result.language ? formatLanguage(result.language) : null;

		if ((lang ?? result.language) === 'bash') {
			const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
			markup = `<span fgcolor="${cmdColor}">${markup}</span>`;
		}
	}

	if (code.length <= HIGHLIGHT_CACHE_MAX_CODE_LEN) {
		const entrySize = (code.length + markup.length) * 2;
		if (cached) {
			highlightCacheBytes -= cached.size;
			highlightCache.delete(cacheKey);
		}

		highlightCache.set(cacheKey, { code, markup, language: detectedLanguage, size: entrySize });
		highlightCacheBytes += entrySize;

		while (highlightCache.size > HIGHLIGHT_CACHE_MAX_ENTRIES || highlightCacheBytes > HIGHLIGHT_CACHE_MAX_BYTES) {
			const oldestKey = highlightCache.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = highlightCache.get(oldestKey);
			if (oldest) highlightCacheBytes -= oldest.size;
			highlightCache.delete(oldestKey);
		}
	}

	return { markup, language: detectedLanguage };
}

function parseImageHeader(buf: Buffer, len: number): { width: number; height: number; format: string | null } {
	// PNG: 8-byte signature + IHDR chunk
	if (
		len >= 24 &&
		buf[0] === 0x89 &&
		buf[1] === 0x50 &&
		buf[2] === 0x4e &&
		buf[3] === 0x47 &&
		buf[4] === 0x0d &&
		buf[5] === 0x0a &&
		buf[6] === 0x1a &&
		buf[7] === 0x0a &&
		buf[12] === 0x49 &&
		buf[13] === 0x48 &&
		buf[14] === 0x44 &&
		buf[15] === 0x52
	) {
		const width = buf.readUInt32BE(16);
		const height = buf.readUInt32BE(20);
		if (width > 0 && height > 0) return { width, height, format: 'PNG' };
	}

	// GIF: GIF87a / GIF89a
	if (
		len >= 10 &&
		buf[0] === 0x47 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x38 &&
		(buf[4] === 0x37 || buf[4] === 0x39) &&
		buf[5] === 0x61
	) {
		const width = buf.readUInt16LE(6);
		const height = buf.readUInt16LE(8);
		if (width > 0 && height > 0) return { width, height, format: 'GIF' };
	}

	// WebP: RIFF....WEBP
	if (
		len >= 30 &&
		buf[0] === 0x52 &&
		buf[1] === 0x49 &&
		buf[2] === 0x46 &&
		buf[3] === 0x46 &&
		buf[8] === 0x57 &&
		buf[9] === 0x45 &&
		buf[10] === 0x42 &&
		buf[11] === 0x50
	) {
		const chunkType = buf.toString('ascii', 12, 16);
		if (chunkType === 'VP8X' && len >= 30) {
			const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
			const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		} else if (chunkType === 'VP8L' && len >= 25 && buf[20] === 0x2f) {
			const b0 = buf[21]!;
			const b1 = buf[22]!;
			const b2 = buf[23]!;
			const b3 = buf[24]!;
			const width = 1 + (((b1 & 0x3f) << 8) | b0);
			const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		} else if (chunkType === 'VP8 ' && len >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
			const width = buf.readUInt16LE(26) & 0x3fff;
			const height = buf.readUInt16LE(28) & 0x3fff;
			if (width > 0 && height > 0) return { width, height, format: 'WebP' };
		}
	}

	// JPEG: FF D8 followed by SOF marker (C0..CF excluding C4, C8, CC)
	if (len >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
		let offset = 2;
		while (offset + 3 < len) {
			if (buf[offset] !== 0xff) break;
			while (offset < len && buf[offset] === 0xff) offset++;
			if (offset >= len) break;

			const marker = buf[offset]!;
			offset++;
			if (marker === 0xd9 || marker === 0xda) break;
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
			if (offset + 2 > len) break;

			const segLen = buf.readUInt16BE(offset);
			if (segLen < 2) break;

			const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
			if (isSof && offset + 7 <= len) {
				const height = buf.readUInt16BE(offset + 3);
				const width = buf.readUInt16BE(offset + 5);
				if (width > 0 && height > 0) return { width, height, format: 'JPEG' };
				break;
			}

			offset += segLen;
		}
	}

	return { width: 0, height: 0, format: null };
}

function getImageInfo(path: string): WorkerRequestMap['img.info']['result'] {
	let stat;
	try {
		stat = statSync(path);
	} catch {
		return { exists: false, width: 0, height: 0, size: 0, format: null };
	}

	if (!stat.isFile()) {
		return { exists: false, width: 0, height: 0, size: 0, format: null };
	}

	const buf = Buffer.allocUnsafe(Math.min(IMAGE_HEADER_MAX_BYTES, Math.max(0, stat.size)));
	let bytesRead = 0;
	let fd: number | null = null;
	try {
		fd = openSync(path, 'r');
		bytesRead = readSync(fd, buf, 0, buf.length, 0);
	} catch {
		return { exists: true, width: 0, height: 0, size: stat.size, format: null };
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// Ignore close error
			}
		}
	}

	const parsed = parseImageHeader(buf, bytesRead);
	return { exists: true, width: parsed.width, height: parsed.height, size: stat.size, format: parsed.format };
}

const DEFAULT_RECENT_EMOJIS = [
	'😀',
	'😂',
	'🥹',
	'😍',
	'🥰',
	'😎',
	'🤔',
	'😅',
	'😭',
	'🔥',
	'✨',
	'❤️',
	'👍',
	'👏',
	'🙌',
	'🙏',
	'🎉',
	'🚀',
	'💯',
	'✅',
	'⚡',
	'💡',
	'👀',
	'🤝',
];

const DEFAULT_RECENT_KAOMOJIS = [
	'¯\\_(ツ)_/¯',
	'(╯°□°)╯︵ ┻━┻',
	'┬─┬ノ( º _ ºノ)',
	'(づ｡◕‿‿◕｡)づ',
	'(ಥ﹏ಥ)',
	'(ง •̀_•́)ง',
	'(¬_¬)',
	'(ಠ_ಠ)',
	'(◕‿◕)',
	'(*^▽^*)',
	'(♥‿♥)',
	'(*/ω＼*)',
	'(⊙_⊙)',
	'ʕ•ᴥ•ʔ',
	'(=^･ω･^=)',
	'(⌐■_■)',
];

const emojiByBaseChar = new Map<string, EmojiTuple>();
for (const tuple of EMOJI_DATA) {
	emojiByBaseChar.set(tuple[0], tuple);
}

const kaomojiByChar = new Map<string, KaomojiTuple>();
for (const tuple of KAOMOJI_DATA) {
	kaomojiByChar.set(tuple[0], tuple);
}

function normalizeSearchText(s: string): string {
	return s
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.trim();
}

function loadUsageMap(kind: PickerMode): Map<string, { count: number; lastUsed: number }> {
	const map = new Map<string, { count: number; lastUsed: number }>();
	if (!db) return map;

	try {
		const rows = db
			.query<{ char: string; count: number; last_used: number }, [string]>(
				'SELECT char, count, last_used FROM emoji_usage WHERE kind = ?',
			)
			.all(kind);
		for (const row of rows) {
			map.set(row.char, { count: row.count, lastUsed: row.last_used });
		}
	} catch {
		// Table may not exist on transient state
	}
	return map;
}

function computeFrecency(entry: { count: number; lastUsed: number } | undefined, nowMs: number): number {
	if (!entry) return 0;
	const ageHours = Math.max(0, (nowMs - entry.lastUsed) / 3600000);
	return entry.count / (1 + ageHours / 48);
}

function toEmojiResult(tuple: EmojiTuple, skinTone: number): EmojiResultItem {
	const baseChar = tuple[0];
	const skins = tuple.length === 6 ? tuple[5] : undefined;
	const hasSkinTones = skins !== undefined && skins.length === 5;
	const char = hasSkinTones && skinTone >= 1 && skinTone <= 5 ? (skins[skinTone - 1] ?? baseChar) : baseChar;
	return {
		char,
		baseChar,
		name: tuple[1],
		esName: tuple[2],
		kind: 'emoji',
		group: tuple[4],
		hasSkinTones,
	};
}

function toKaomojiResult(tuple: KaomojiTuple): EmojiResultItem {
	return {
		char: tuple[0],
		baseChar: tuple[0],
		name: tuple[1],
		esName: tuple[2],
		kind: 'kaomoji',
		hasSkinTones: false,
	};
}

function queryEmojis(params: WorkerRequestMap['emoji.query']['params']): WorkerRequestMap['emoji.query']['result'] {
	const { mode, category, query, skinTone } = params;
	const normQuery = normalizeSearchText(query);
	const nowMs = Date.now();
	const defaultLimit = normQuery.length > 0 ? 120 : mode === 'emoji' ? 240 : 120;
	const limit = params.limit ?? defaultLimit;

	if (mode === 'emoji') {
		const exact = emojiByBaseChar.get(query.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, ''));
		if (exact) return { items: [toEmojiResult(exact, skinTone)], total: 1 };
		if (normQuery.length > 0) {
			const usageMap = loadUsageMap(mode);
			const terms = normQuery.split(/\s+/).filter((t) => t.length > 0);
			const scored: { tuple: EmojiTuple; score: number }[] = [];

			for (const tuple of EMOJI_DATA) {
				const keywords = tuple[3];
				if (!terms.every((t) => keywords.includes(t))) continue;

				const enNorm = normalizeSearchText(tuple[1]);
				const esNorm = normalizeSearchText(tuple[2]);
				let score = 1;
				if (enNorm === normQuery || esNorm === normQuery) score = 100;
				else if (enNorm.startsWith(normQuery) || esNorm.startsWith(normQuery)) score = 60;
				else if (keywords.startsWith(normQuery) || keywords.includes(` ${normQuery}`)) score = 30;
				else score = 10;

				score += Math.min(20, computeFrecency(usageMap.get(tuple[0]), nowMs) * 2);
				scored.push({ tuple, score });
			}

			scored.sort((a, b) => b.score - a.score);
			const items = scored.slice(0, limit).map((s) => toEmojiResult(s.tuple, skinTone));
			return { items, total: scored.length };
		}

		if (category === 'recent') {
			const usedChars = Array.from(loadUsageMap(mode).entries())
				.map(([ch, u]) => ({ ch, score: computeFrecency(u, nowMs) }))
				.sort((a, b) => b.score - a.score);

			const results: EmojiResultItem[] = [];
			const seen = new Set<string>();
			for (const { ch } of usedChars) {
				const tuple = emojiByBaseChar.get(ch);
				if (!tuple || seen.has(ch)) continue;
				seen.add(ch);
				results.push(toEmojiResult(tuple, skinTone));
				if (results.length >= limit) break;
			}

			if (results.length === 0) {
				for (const ch of DEFAULT_RECENT_EMOJIS) {
					const tuple = emojiByBaseChar.get(ch);
					if (tuple) results.push(toEmojiResult(tuple, skinTone));
				}
			}

			return { items: results, total: results.length };
		}

		const groupNum = Number(category);
		const matches = EMOJI_DATA.filter((tuple) => tuple[4] === groupNum);
		const items = matches.slice(0, limit).map((t) => toEmojiResult(t, skinTone));
		return { items, total: matches.length };
	}

	// kaomoji mode
	if (normQuery.length > 0) {
		const usageMap = loadUsageMap(mode);
		const terms = normQuery.split(/\s+/).filter((t) => t.length > 0);
		const scored: { tuple: KaomojiTuple; score: number }[] = [];

		for (const tuple of KAOMOJI_DATA) {
			const keywords = tuple[3];
			if (!terms.every((t) => keywords.includes(t))) continue;

			const enNorm = normalizeSearchText(tuple[1]);
			const esNorm = normalizeSearchText(tuple[2]);
			let score = 1;
			if (enNorm === normQuery || esNorm === normQuery) score = 100;
			else if (enNorm.startsWith(normQuery) || esNorm.startsWith(normQuery)) score = 60;
			else if (keywords.startsWith(normQuery) || keywords.includes(` ${normQuery}`)) score = 30;
			else score = 10;

			score += Math.min(20, computeFrecency(usageMap.get(tuple[0]), nowMs) * 2);
			scored.push({ tuple, score });
		}

		scored.sort((a, b) => b.score - a.score);
		const items = scored.slice(0, limit).map((s) => toKaomojiResult(s.tuple));
		return { items, total: scored.length };
	}

	if (category === 'recent') {
		const usedChars = Array.from(loadUsageMap(mode).entries())
			.map(([ch, u]) => ({ ch, score: computeFrecency(u, nowMs) }))
			.sort((a, b) => b.score - a.score);

		const results: EmojiResultItem[] = [];
		const seen = new Set<string>();
		for (const { ch } of usedChars) {
			const tuple = kaomojiByChar.get(ch);
			if (!tuple || seen.has(ch)) continue;
			seen.add(ch);
			results.push(toKaomojiResult(tuple));
			if (results.length >= limit) break;
		}

		if (results.length === 0) {
			for (const ch of DEFAULT_RECENT_KAOMOJIS) {
				const tuple = kaomojiByChar.get(ch);
				if (tuple) results.push(toKaomojiResult(tuple));
			}
		}

		return { items: results, total: results.length };
	}

	const matches = KAOMOJI_DATA.filter((tuple) => tuple[4] === category);
	const items = matches.slice(0, limit).map(toKaomojiResult);
	return { items, total: matches.length };
}

function recordEmojiUsage(
	params: WorkerRequestMap['emoji.recordUsage']['params'],
): WorkerRequestMap['emoji.recordUsage']['result'] {
	if (db) {
		db.query(
			`INSERT INTO emoji_usage (char, kind, count, last_used) VALUES (?, ?, 1, ?)
			 ON CONFLICT(char) DO UPDATE SET count = count + 1, last_used = excluded.last_used`,
		).run(params.char, params.kind, Date.now());
	}
	return { ok: true };
}

function dispatch(req: WorkerRequest): unknown {
	switch (req.op as WorkerOp) {
		case 'ping':
			return { ok: true };
		case 'db.init':
			return initDb(req.params as WorkerRequestMap['db.init']['params']);
		case 'db.entries':
			return { entries: getEntries() };
		case 'db.selectConflict': {
			const p = req.params as WorkerRequestMap['db.selectConflict']['params'];
			return { id: selectConflict(p.type, p.content) };
		}
		case 'db.insert':
			return insertEntry(req.params as WorkerRequestMap['db.insert']['params']);
		case 'db.updateProperty':
			return updateProperty(req.params as WorkerRequestMap['db.updateProperty']['params']);
		case 'db.delete': {
			const p = req.params as WorkerRequestMap['db.delete']['params'];
			const res = requireDb().query('DELETE FROM clipboard WHERE id = ?').run(p.id);
			return { deleted: res.changes > 0 };
		}
		case 'db.deleteOldest':
			return deleteOldest(req.params as WorkerRequestMap['db.deleteOldest']['params']);
		case 'db.clear':
			return clearDb(req.params as WorkerRequestMap['db.clear']['params']);
		case 'db.close':
			if (db) {
				db.close();
				db = null;
			}
			return { ok: true };
		case 'db.search':
			return searchEntries(req.params as WorkerRequestMap['db.search']['params']);
		case 'hljs.detect': {
			const p = req.params as WorkerRequestMap['hljs.detect']['params'];
			return { language: detectLanguage(p.code) };
		}
		case 'hljs.highlight': {
			const p = req.params as WorkerRequestMap['hljs.highlight']['params'];
			return highlightCode(p.code, p.language, p.light);
		}
		case 'hljs.listLanguages':
			return { languages: availableLanguages };
		case 'img.info': {
			const p = req.params as WorkerRequestMap['img.info']['params'];
			return getImageInfo(p.path);
		}
		case 'emoji.query': {
			const p = req.params as WorkerRequestMap['emoji.query']['params'];
			return queryEmojis(p);
		}
		case 'emoji.recordUsage': {
			const p = req.params as WorkerRequestMap['emoji.recordUsage']['params'];
			return recordEmojiUsage(p);
		}
		default:
			throw new Error(`Unknown op: ${String(req.op)}`);
	}
}

function writeMessage(msg: WorkerResponse): void {
	process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function handleLine(line: string): void {
	if (!line.trim()) return;
	let req: WorkerRequest;
	try {
		req = JSON.parse(line) as WorkerRequest;
	} catch (err) {
		writeMessage({ id: -1, ok: false, error: `Invalid JSON: ${String(err)}` });
		return;
	}

	try {
		writeMessage({ id: req.id, ok: true, result: dispatch(req) });
	} catch (err) {
		writeMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
	}
}

async function main(): Promise<void> {
	writeMessage({ id: 0, event: 'ready', languages: availableLanguages });

	const reader = Bun.stdin.stream().getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });

			let newlineIndex = buffer.indexOf('\n');
			while (newlineIndex !== -1) {
				const line = buffer.slice(0, newlineIndex);
				buffer = buffer.slice(newlineIndex + 1);
				handleLine(line);
				newlineIndex = buffer.indexOf('\n');
			}
		}

		buffer += decoder.decode();
		if (buffer.trim()) {
			handleLine(buffer);
		}
	} finally {
		if (db) {
			db.close();
			db = null;
		}
	}
}

main().catch((err) => {
	process.stderr.write(`${String(err)}\n`);
	process.exit(1);
});
