// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gda from 'gi://Gda';

const columns = new Set(['type', 'content', 'pinned', 'tag', 'datetime', 'metadata', 'title']);

function connection(spec) {
    if (Gda.__version__ === '6.0')
        return new Gda.Connection({ provider: Gda.Config.get_provider('SQLite'), cncString: spec });
    const conn = Gda.Connection.new_from_string('SQLite', spec, null, Gda.ConnectionOptions.THREAD_ISOLATED);
    if (conn.cnc_string === spec) return conn;
    return Gda.Connection.new_from_string('SQLite', `:@:@${spec}`, null, Gda.ConnectionOptions.THREAD_ISOLATED);
}

export class Sqlite {
    constructor() {
        this.db = null;
        this.statements = new Map();
        this.jsonAvailable = false;
    }

    _statement(sql, bindings = []) {
        if (!this.db) throw new Error('Database is not initialized');
        let index = 0;
        const values = [];
        const query = sql.replace(/\?/g, () => {
            const value = bindings[index++];
            if (value === null || value === undefined) return 'NULL';
            const name = `p${values.length}`;
            values.push([name, value]);
            return `##${name}::${typeof value === 'number' ? 'gint64' : 'string'}`;
        });
        if (index !== bindings.length) throw new Error('Incorrect number of SQL parameters');
        let statement = this.statements.get(query);
        if (!statement) {
            [statement] = this.db.parse_sql_string(query);
            if (this.statements.size >= 128) this.statements.delete(this.statements.keys().next().value);
            this.statements.set(query, statement);
        } else {
            this.statements.delete(query);
            this.statements.set(query, statement);
        }
        const [, params] = statement.get_parameters();
        for (const [name, value] of values) params.get_holder(name).set_value(value);
        return [statement, params];
    }

    select(sql, bindings = []) {
        const [statement, params] = this._statement(sql, bindings);
        const model = this.db.statement_execute_select(statement, params);
        const rows = [];
        for (let row = 0; row < model.get_n_rows(); row++) {
            const result = {};
            for (let col = 0; col < model.get_n_columns(); col++) {
                const value = model.get_value_at(col, row);
                result[model.get_column_name(col)] = Gda.Text && value instanceof Gda.Text ? value.get_string() : value;
            }
            rows.push(result);
        }
        return rows;
    }

    _run(sql, bindings = []) {
        const [statement, params] = this._statement(sql, bindings);
        return this.db.statement_execute_non_select(statement, params)[0];
    }

    _transaction(fn) {
        this.db.begin_transaction(null, Gda.TransactionIsolation.UNKNOWN);
        try {
            const result = fn();
            this.db.commit_transaction(null);
            return result;
        } catch (error) {
            this.db.rollback_transaction(null);
            throw error;
        }
    }

    init({ path, skipEntries = false }) {
        this.close();
        // Verify FTS support before opening or changing the persistent database.
        this.db = connection('DB_NAME=:memory:');
        try {
            this.db.open();
            this._run("CREATE VIRTUAL TABLE capability_test USING fts5(content, tokenize='trigram case_sensitive 0')");
            try {
                this.jsonAvailable = this.select('SELECT json_array(1) AS value')[0].value === '[1]';
            } catch {
                this.jsonAvailable = false;
            }
        } finally {
            this.close();
        }
        let spec = 'DB_NAME=:memory:';
        if (path !== null) {
            if (typeof path !== 'string' || !path.endsWith('.db')) throw new Error('SQLite path must end in .db');
            const file = Gio.File.new_for_path(path);
            const parent = file.get_parent();
            if (!parent) throw new Error('Invalid SQLite path');
            GLib.mkdir_with_parents(parent.get_path(), 0o700);
            spec = `DB_DIR=${Gda.rfc1738_encode(parent.get_path())};DB_NAME=${Gda.rfc1738_encode(file.get_basename().slice(0, -3))}`;
        }
        this.db = connection(spec);
        try {
            this.db.open();
            this.select('PRAGMA busy_timeout = 5000');
            const count = this.select("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'")[0].count;
            const hasVersion = this.select("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clipboard_version'").length > 0;
            const versionRow = hasVersion ? this.select('SELECT version FROM clipboard_version LIMIT 1')[0] : null;
            const version = versionRow?.version ?? 0;
            if (version > 7) throw new Error(`Unsupported database version: ${version}`);
            const backup = path === null ? null : Gio.File.new_for_path(`${path}.bak-gda`);
            const pending = path === null ? null : Gio.File.new_for_path(`${path}.bak-gda.pending`);
            const backedUp = (backup?.query_exists(null) ?? false) && !(pending?.query_exists(null) ?? false);
            if (version === 2 && path !== null && !backedUp) {
                // A pending marker means an earlier migration did not finish.
                if (pending.query_exists(null) && backup.query_exists(null)) backup.delete(null);
                if (!pending.query_exists(null)) pending.create(Gio.FileCreateFlags.PRIVATE, null).close(null);
                this._run('VACUUM INTO ?', [backup.get_path()]);
            }
            if (!count) this.select('PRAGMA auto_vacuum = INCREMENTAL');
            if (version < 7) this._transaction(() => {
                this._run('CREATE TABLE IF NOT EXISTS clipboard_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER)');
                if (!versionRow) this._run('INSERT OR IGNORE INTO clipboard_version (id, version) VALUES (1, 0)');
                if (version === 0)
                    this._run('CREATE TABLE IF NOT EXISTS clipboard (id INTEGER NOT NULL UNIQUE PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, content TEXT NOT NULL, pinned BOOLEAN NOT NULL, tag TEXT, datetime TIMESTAMP NOT NULL, metadata TEXT, UNIQUE (type, content))');
                if (version <= 1) {
                    const fields = this.select('PRAGMA table_info(clipboard)').map(row => row.name);
                    if (!fields.includes('title')) this._run('ALTER TABLE clipboard ADD COLUMN title TEXT');
                }
                if (version <= 2 && !backedUp) {
                    for (const row of this.select('SELECT id, type, content FROM clipboard WHERE instr(content, ?) > 0', ['\\\\'])) {
                        const content = row.content.replace(/\\\\/g, '\\');
                        if (this.select('SELECT id FROM clipboard WHERE type = ? AND content = ? AND id != ? LIMIT 1', [row.type, content, row.id]).length)
                            this._run('DELETE FROM clipboard WHERE id = ?', [row.id]);
                        else this._run('UPDATE clipboard SET content = ? WHERE id = ?', [content, row.id]);
                    }
                }
                if (version <= 3) {
                    this._run("CREATE VIRTUAL TABLE IF NOT EXISTS clipboard_fts USING fts5(content, title, metadata, content='clipboard', content_rowid='id', tokenize='trigram case_sensitive 0')");
                    this._run("CREATE TRIGGER IF NOT EXISTS clipboard_ai AFTER INSERT ON clipboard BEGIN INSERT INTO clipboard_fts(rowid, content, title, metadata) VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, '')); END");
                    this._run("CREATE TRIGGER IF NOT EXISTS clipboard_ad AFTER DELETE ON clipboard BEGIN INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata) VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, '')); END");
                    this._run("CREATE TRIGGER IF NOT EXISTS clipboard_au AFTER UPDATE ON clipboard BEGIN INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata) VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, '')); INSERT INTO clipboard_fts(rowid, content, title, metadata) VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, '')); END");
                    // Gda tries to read a last inserted row even for FTS control commands.
                    this._run('CREATE TEMP TABLE clipboard_fts_rebuild (id INTEGER PRIMARY KEY)');
                    this._run("CREATE TEMP TRIGGER clipboard_fts_rebuild_ai AFTER INSERT ON clipboard_fts_rebuild BEGIN INSERT INTO clipboard_fts(clipboard_fts) VALUES('rebuild'); END");
                    this._run('INSERT INTO clipboard_fts_rebuild (id) VALUES (1)');
                    this._run('DROP TABLE clipboard_fts_rebuild');
                }
                if (version <= 4) {
                    this._run('CREATE TABLE IF NOT EXISTS emoji_usage (char TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1, last_used INTEGER NOT NULL)');
                    this._run('CREATE INDEX IF NOT EXISTS idx_emoji_usage_kind ON emoji_usage (kind, last_used DESC)');
                }
                if (version === 6) {
                    this._run('DROP TRIGGER IF EXISTS clipboard_ad_ocr');
                    this._run('DROP TABLE IF EXISTS image_ocr_fts');
                    this._run('DROP TABLE IF EXISTS image_ocr');
                }
                this._run('UPDATE clipboard_version SET version = 7 WHERE id = 1');
            });
            if (pending?.query_exists(null)) pending.delete(null);
            this.select('PRAGMA journal_mode = WAL');
            this.select('PRAGMA synchronous = NORMAL');
            return skipEntries ? { entries: [] } : this._entries();
        } catch (error) {
            this.close();
            throw error;
        }
    }

    close() {
        if (this.db) this.db.close();
        this.db = null;
        this.statements.clear();
    }

    searchRows(sql, bindings, includeContent) {
        if (!this.jsonAvailable) return this.select(sql, bindings);
        // Cross the introspection boundary once per query instead of once per field.
        const columns = includeContent
            ? "'id', id, 'type', type, 'content', content, 'title', title, 'metadata', metadata"
            : "'id', id";
        const query = `SELECT json_group_array(json_object(${columns})) AS entries FROM (${sql})`;
        return JSON.parse(this.select(query, bindings)[0].entries);
    }

    _entries() {
        const fields = 'id, type, content, pinned, tag, CAST(datetime AS TEXT) AS datetime, metadata, title';
        const query = `SELECT ${fields} FROM clipboard ORDER BY datetime DESC`;
        if (this.jsonAvailable) {
            // SQLite can encode the wire format without allocating a second history in JS.
            const sql = `SELECT json_group_array(json_object(
                'id', id, 'type', type, 'content', content,
                'pinned', json(CASE WHEN pinned THEN 'true' ELSE 'false' END),
                'tag', tag, 'datetime', datetime,
                'metadata', json(CASE WHEN json_valid(metadata) THEN metadata ELSE 'null' END),
                'title', coalesce(title, '')
            )) AS encodedEntries FROM (${query})`;
            return this.select(sql)[0];
        }
        const entries = this.select(query).map(row => {
            let metadata = null;
            try { metadata = row.metadata ? JSON.parse(row.metadata) : null; } catch { /* malformed historical metadata */ }
            return { ...row, pinned: Boolean(row.pinned), metadata, title: row.title ?? '' };
        });
        return { entries };
    }

    _conflict(type, content) {
        return this.select('SELECT id FROM clipboard WHERE type = ? AND content = ? LIMIT 1', [type, content])[0]?.id ?? null;
    }

    handle(op, p) {
        if (op === 'db.init') return this.init(p);
        if (op === 'db.close') { this.close(); return { ok: true }; }
        switch (op) {
        case 'db.entries': return this._entries();
        case 'db.selectConflict': return { id: this._conflict(p.type, p.content) };
        case 'db.insert': {
            this._run('INSERT INTO clipboard (type, content, pinned, datetime, metadata) VALUES (?, ?, 0, ?, ?)', [p.type, p.content, p.datetime, p.metadata ? JSON.stringify(p.metadata) : null]);
            const id = this.select('SELECT last_insert_rowid() AS id')[0].id;
            return { entry: { id, type: p.type, content: p.content, pinned: false, tag: null, datetime: p.datetime, metadata: p.metadata, title: '' } };
        }
        case 'db.updateProperty': {
            if (!columns.has(p.property)) throw new Error(`Invalid update column: ${p.property}`);
            const value = p.property === 'pinned' ? Number(Boolean(p.value)) : p.property === 'metadata' ? (p.value === null ? null : JSON.stringify(p.value)) : p.property === 'tag' && p.value === '' ? null : p.value;
            try { this._run(`UPDATE clipboard SET "${p.property}" = ? WHERE id = ?`, [value, p.id]); }
            catch (error) {
                if (String(error).includes('UNIQUE') && (p.property === 'type' || p.property === 'content')) {
                    const row = this.select('SELECT type, content FROM clipboard WHERE id = ? LIMIT 1', [p.id])[0];
                    if (row) return { conflictId: this._conflict(p.property === 'type' ? value : row.type, p.property === 'content' ? value : row.content) ?? -1 };
                }
                throw error;
            }
            return { conflictId: -1 };
        }
        case 'db.delete': return { deleted: this._run('DELETE FROM clipboard WHERE id = ?', [p.id]) > 0 };
        case 'db.clear':
        case 'db.deleteOldest': {
            const filter = 'NOT (pinned = 1 OR tag IS NOT NULL)';
            let predicate, bindings;
            if (op === 'db.clear') { predicate = p.keepPinnedAndTagged ? filter : '1'; bindings = []; }
            else {
                predicate = `id IN (SELECT id FROM clipboard WHERE ${filter} ORDER BY datetime DESC LIMIT -1 OFFSET ?)`;
                bindings = [p.offset];
                if (p.olderThanMinutes > 0) { predicate += ` OR (${filter} AND datetime < datetime('now', ?))`; bindings.push(`-${p.olderThanMinutes} minutes`); }
            }
            const deleted = this._transaction(() => {
                const ids = this.select(`SELECT id FROM clipboard WHERE ${predicate} ORDER BY id`, bindings).map(row => row.id);
                this._run(`DELETE FROM clipboard WHERE ${predicate}`, bindings);
                return ids;
            });
            return { deleted };
        }
        default: throw new Error(`Unknown operation: ${op}`);
        }
    }

    usage(kind) {
        return this.select('SELECT char, count, CAST(last_used AS TEXT) AS last_used FROM emoji_usage WHERE kind = ?', [kind]).map(row => ({ ...row, last_used: Number(row.last_used) }));
    }

    recordUsage(char, kind, nowMs) {
        if (!this.db) return;
        this._run('INSERT INTO emoji_usage (char, kind, count, last_used) VALUES (?, ?, 1, ?) ON CONFLICT(char) DO UPDATE SET count = count + 1, last_used = excluded.last_used', [char, kind, nowMs]);
    }
}
