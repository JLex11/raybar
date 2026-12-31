// SPDX-License-Identifier: GPL-3.0-or-later
// SQLite, regex matching and grammar initialization must not block Shell's frame clock.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import { availableLanguages } from './highlightLanguages.js';

const Unix = GLib.check_version(2, 80, 0) === null ? (await import('gi://GioUnix')).default :
	{ InputStream: Gio.UnixInputStream, OutputStream: Gio.UnixOutputStream };
const input = new Gio.DataInputStream({ base_stream: new Unix.InputStream({ fd: 0 }) });
const output = new Unix.OutputStream({ fd: 1 });
const encoder = new TextEncoder();
let db = null;
const catalog = { getLanguage: id => availableLanguages.find(language => language.id === id) };

async function dispatch({ op, params }) {
	switch (op) {
		case 'ping':
			return { ok: true };
		case 'db.init': {
			db?.close();
			db = null;
			const { Sqlite } = await import('./sqlite.js');
			const next = new Sqlite();
			try {
				const result = await next.init(params);
				db = next;
				return result;
			} catch (error) {
				next.close();
				throw error;
			}
		}
		case 'db.close':
			db?.close();
			db = null;
			return { ok: true };
		case 'db.search': {
			if (!db) throw new Error('Database is not initialized');
			const { searchEntries } = await import('./search.js');
			return searchEntries(params, (sql, bindings, includeContent) => db.searchRows(sql, bindings, includeContent));
		}
		case 'hljs.listLanguages':
			return { languages: availableLanguages };
		case 'hljs.detect': {
			const { probeCode } = await import('./codeDetection.js');
			const language = await probeCode(params.code, catalog);
			if (language !== undefined) return { language };
			const { detectLanguage } = await import('./highlight.js');
			return { language: await detectLanguage(params.code) };
		}
		case 'hljs.highlight': {
			const { highlightCode } = await import('./highlight.js');
			return highlightCode(params.code, params.language, params.light);
		}
		case 'img.info': {
			const { getImageInfo } = await import('./image.js');
			return getImageInfo(params.path);
		}
		case 'emoji.query': {
			const { queryEmojis } = await import('./emoji.js');
			const usage = params.query.trim() || params.category === 'recent' ? db?.usage(params.mode) : null;
			return queryEmojis(params, usage ?? []);
		}
		case 'emoji.recordUsage':
			db?.recordUsage(params.char, params.kind, Date.now());
			return { ok: true };
		default:
			if (!db || !op.startsWith('db.')) throw new Error('Unknown operation or database closed');
			return db.handle(op, params);
	}
}

function write(message) {
	const entries = message.result?.encodedEntries;
	if (typeof entries === 'string') {
		// Only the SQLite JSON aggregate is already encoded. Escape the request id as usual.
		output.write_all(encoder.encode(`{"id":${JSON.stringify(message.id ?? null)},"ok":true,"result":{"entries":`), null);
		output.write_all(encoder.encode(entries), null);
		output.write_all(encoder.encode('}}\n'), null);
		return;
	}
	output.write_all(encoder.encode(JSON.stringify(message) + '\n'), null);
}

write({ id: 0, event: 'ready', languages: availableLanguages });
let searchRows = 0;
try {
	while (true) {
		const [line] = input.read_line_utf8(null);
		if (line === null) break;
		if (!line.trim()) continue;
		let request, response;
		try {
			request = JSON.parse(line);
			const result = await dispatch(request);
			response = { id: request.id, ok: true, result };
		} catch (error) {
			response = { id: request?.id ?? 0, ok: false, error: error.message };
		}
		write(response);
		// Collect after sending results, before blocking on stdin. Amortize small searches
		// so typing doesn't pay for a full collection on every keystroke.
		const matches = response.result?.ids?.length ?? 0;
		searchRows += matches;
		if (matches > 1000 || searchRows >= 4000 ||
			response.result?.entries?.length > 1000 || response.result?.encodedEntries?.length > 256 * 1024) {
			searchRows = 0;
			response = null;
			System.gc();
		}
	}
} finally {
	db?.close();
	input.close(null);
	output.close(null);
}
