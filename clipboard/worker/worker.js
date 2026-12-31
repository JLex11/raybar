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
			const { detectLanguage } = await import('./highlight.js');
			return { language: detectLanguage(params.code) };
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
	output.write_all(encoder.encode(JSON.stringify(message) + '\n'), null);
}

write({ id: 0, event: 'ready', languages: availableLanguages });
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
		// The worker may block on stdin for 30 seconds with a large snapshot still on its heap.
		if (response.result?.entries?.length > 1000) {
			response = null;
			System.gc();
		}
	}
} finally {
	db?.close();
	input.close(null);
	output.close(null);
}
