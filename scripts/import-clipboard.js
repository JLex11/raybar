// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const DATA = GLib.get_user_data_dir();
const CONFIG = GLib.get_user_config_dir();
const TARGET = 'spotlight@nin';
const SCHEMA = 'org.gnome.shell.extensions.spotlight';
const path = (...parts) => GLib.build_filenamev(parts);
const file = name => Gio.File.new_for_path(name);
const exists = name => file(name).query_exists(null);
const isFile = name => GLib.file_test(name, GLib.FileTest.IS_REGULAR);
const isDir = name => GLib.file_test(name, GLib.FileTest.IS_DIR);
const read = name => new TextDecoder().decode(GLib.file_get_contents(name)[1]);
const json = name => JSON.parse(read(name));

function write(name, content, exclusive = false) {
    const output = file(name).create(exclusive ? Gio.FileCreateFlags.PRIVATE : Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    output.write_all(new TextEncoder().encode(content), null);
    output.close(null);
}

function entries(name) {
    const enumerator = file(name).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const names = [];
    let info;
    while ((info = enumerator.next_file(null)))
        names.push(info.get_name());
    enumerator.close(null);
    return names;
}

function removeTree(name) {
    if (!exists(name)) return;
    if (isDir(name))
        for (const child of entries(name)) removeTree(path(name, child));
    file(name).delete(null);
}

function copyTree(source, target) {
    file(target).make_directory(null);
    for (const child of entries(source)) {
        const from = path(source, child), to = path(target, child);
        if (isDir(from)) copyTree(from, to);
        else file(from).copy(file(to), Gio.FileCopyFlags.NONE, null, null);
    }
}

function settings(folder, name) {
    const source = Gio.SettingsSchemaSource.new_from_directory(path(folder, 'schemas'), null, false);
    const schema = source.lookup(name, false);
    if (!schema) throw new Error('Cannot find clipboard settings');
    return Gio.Settings.new_full(schema, null, null);
}

function sourceProfile() {
    const root = path(DATA, 'gnome-shell', 'extensions');
    for (const name of isDir(root) ? entries(root) : []) {
        const folder = path(root, name);
        const match = /^([a-z]+)@boerdereinar\.dev$/.exec(name);
        if (!match || !isFile(path(folder, 'metadata.json'))) continue;
        const metadata = json(path(folder, 'metadata.json'));
        const schema = `org.gnome.shell.extensions.${match[1]}`;
        if (metadata.uuid !== name || metadata['settings-schema'] !== schema) continue;
        const profile = settings(folder, schema);
        const keys = profile.settings_schema.list_keys();
        if (['clipboard-history', 'database-location', 'open-clipboard-dialog-shortcut'].every(key => keys.includes(key)))
            return [name, profile];
    }
    throw new Error('No compatible local clipboard installation found');
}

function settingChanges(old, current) {
    const changes = [];
    for (const key of old.settings_schema.list_keys()) {
        const value = old.get_user_value(key);
        if (value === null || ['database-location', 'ocr-enabled', 'ocr-languages'].includes(key)) continue;
        if (!current.settings_schema.has_key(key) || !current.settings_schema.get_key(key).range_check(value))
            throw new Error(`Incompatible setting ${key}`);
        changes.push([current, key, value]);
    }
    for (const child of old.list_children()) {
        if (!current.list_children().includes(child)) throw new Error(`Incompatible settings group ${child}`);
        changes.push(...settingChanges(old.get_child(child), current.get_child(child)));
    }
    return changes;
}

function relocate(entry, oldImages, newImages) {
    if (!entry || typeof entry.type !== 'string' || typeof entry.content !== 'string')
        throw new Error('Invalid clipboard item');
    if (entry.type === 'Image') {
        const image = Gio.File.new_for_uri(entry.content);
        if (image.has_parent(file(oldImages)))
            entry.content = file(path(newImages, image.get_basename())).get_uri();
    } else if (entry.type === 'Group') {
        for (const item of entry.metadata?.items || []) relocate(item, oldImages, newImages);
    }
}

function sqlString(value) { return `'${value.replaceAll("'", "''")}'`; }

async function copyDatabase(source, target, oldImages, newImages) {
    if (source.endsWith('.json')) {
        const doc = json(source);
        if (!Array.isArray(doc.entries) || ![1, 2].includes(doc.version ?? 1)) throw new Error('Unsupported history format');
        for (const entry of doc.entries) {
            if (typeof entry.datetime !== 'string' || !GLib.DateTime.new_from_iso8601(entry.datetime, GLib.TimeZone.new_utc()))
                throw new Error('Invalid clipboard date');
            relocate(entry, oldImages, newImages);
        }
        write(target, JSON.stringify(doc));
        return doc.entries.length;
    }
    const Gda = (await import('gi://Gda')).default;
    const open = (name, readonly) => {
        const directory = GLib.path_get_dirname(name);
        const basename = GLib.path_get_basename(name).replace(/\.db$/, '');
        const cncString = `DB_DIR=${Gda.rfc1738_encode(directory)};DB_NAME=${Gda.rfc1738_encode(basename)}`;
        const options = readonly ? Gda.ConnectionOptions.READ_ONLY : Gda.ConnectionOptions.NONE;
        const connection = Gda.__version__ === '6.0'
            ? new Gda.Connection({provider: Gda.Config.get_provider('SQLite'), cncString, options})
            : Gda.Connection.new_from_string('SQLite', cncString, null, options);
        connection.open();
        return connection;
    };
    const src = open(source, true);
    try { src.execute_non_select_command(`VACUUM INTO ${sqlString(target)}`); }
    finally { src.close(); }
    const db = open(target, false);
    try {
        const count = db.execute_select_command('SELECT count(*) FROM clipboard').get_value_at(0, 0);
        const rows = db.execute_select_command("SELECT id,type,content,metadata FROM clipboard WHERE type IN ('Image','Group')");
        db.execute_non_select_command('BEGIN');
        for (let i = 0; i < rows.get_n_rows(); i++) {
            const id = rows.get_value_at(0, i), kind = rows.get_value_at(1, i), content = rows.get_value_at(2, i);
            const meta = rows.get_value_at(3, i);
            const entry = {type: kind, content, metadata: meta ? JSON.parse(meta) : null};
            relocate(entry, oldImages, newImages);
            if (kind === 'Image' && entry.content !== content)
                db.execute_non_select_command(`UPDATE clipboard SET content=${sqlString(entry.content)} WHERE id=${Number(id)}`);
            else if (kind === 'Group' && meta)
                db.execute_non_select_command(`UPDATE clipboard SET metadata=${sqlString(JSON.stringify(entry.metadata))} WHERE id=${Number(id)}`);
        }
        db.execute_non_select_command('COMMIT');
        const check = db.execute_select_command('PRAGMA integrity_check');
        if (check.get_n_rows() !== 1 || check.get_value_at(0, 0) !== 'ok') throw new Error('Invalid history database');
        return Number(count);
    } finally { db.close(); }
}

async function importProfile(extension) {
    const [uuid, old] = sourceProfile();
    const backend = old.get_string('database-backend');
    if (backend === 'memory' || (backend === 'default' && old.get_boolean('in-memory-database')))
        throw new Error('Memory-only history must be exported before disabling the original manager');
    const shell = Gio.Settings.new('org.gnome.shell');
    if (shell.get_strv('enabled-extensions').includes(uuid) && !shell.get_strv('disabled-extensions').includes(uuid))
        throw new Error('Disable the original manager before importing');
    const main = settings(extension, SCHEMA);
    if (main.get_boolean('clipboard-enabled')) throw new Error('Turn off clipboard history in Spotlight before importing');
    const current = settings(extension, `${SCHEMA}.clipboard`);
    const source = path(DATA, uuid), dest = path(DATA, TARGET);
    const actions = path(CONFIG, uuid, 'actions.json'), output = path(CONFIG, TARGET, 'actions.json');
    if (exists(dest) || current.get_string('database-location') || (exists(actions) && exists(output)))
        throw new Error('Existing Spotlight data would conflict with the import');
    const changes = settingChanges(old, current);
    const slug = uuid.split('@')[0];
    changes.push([main, 'previous-clipboard-interface', new GLib.Variant('s', slug[0].toUpperCase() + slug.slice(1))]);
    for (const [group, key, value] of changes) {
        const existing = group.get_user_value(key);
        if (!group.is_writable(key) || (existing !== null && !existing.equal(value))) throw new Error(`Conflicting Spotlight setting ${key}`);
    }
    const location = old.get_string('database-location');
    const stem = (location || path(source, 'clipboard.db')).replace(/\.(db|json)$/, '');
    const temp = path(DATA, `.spotlight-import-${GLib.uuid_string_random()}`);
    if (GLib.mkdir_with_parents(temp, 0o700) !== 0) throw new Error('Cannot create temporary directory');
    const stage = path(temp, 'profile');
    let count = 0;
    try {
        file(stage).make_directory(null);
        file(stage).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
        if (isDir(path(source, 'images'))) copyTree(path(source, 'images'), path(stage, 'images'));
        for (const suffix of ['.db', '.json'])
            if (isFile(stem + suffix)) count += await copyDatabase(stem + suffix, path(stage, `clipboard${suffix}`), path(source, 'images'), path(dest, 'images'));
        const required = {sqlite: '.db', json: '.json'}[backend];
        if (required && !isFile(path(stage, `clipboard${required}`))) throw new Error('Selected history database is unavailable');
        if (location && !['.db', '.json'].some(suffix => isFile(path(stage, `clipboard${suffix}`)))) throw new Error('Custom database is unavailable');
        let config;
        if (exists(actions)) {
            config = json(actions);
            if (!Array.isArray(config.actions)) throw new Error('Invalid actions file');
        }
        if (main.get_boolean('clipboard-enabled') || exists(dest)) throw new Error('Spotlight was activated during import');
        file(stage).move(file(dest), Gio.FileCopyFlags.NONE, null, null);
        const applied = [];
        let created = false;
        try {
            if (exists(actions)) {
                GLib.mkdir_with_parents(path(CONFIG, TARGET), 0o700);
                write(output, JSON.stringify(config), true);
                created = true;
            }
            for (const [group, key, value] of changes) {
                if (group.get_user_value(key) === null) {
                    if (!group.set_value(key, value)) throw new Error(`Failed to apply ${key}`);
                    applied.push([group, key]);
                }
            }
            Gio.Settings.sync();
            for (const [group, key, value] of changes)
                if (!group.get_value(key).equal(value)) throw new Error(`Failed to verify ${key}`);
        } catch (error) {
            for (const [group, key] of applied) group.reset(key);
            Gio.Settings.sync();
            if (created) file(output).delete(null);
            file(dest).move(file(stage), Gio.FileCopyFlags.NONE, null, null);
            throw error;
        }
    } finally { removeTree(temp); }
    print(`Imported ${count} ${count === 1 ? 'record' : 'records'}. Enable clipboard history to use this profile.`);
}

try {
    const [script] = GLib.filename_from_uri(import.meta.url);
    await importProfile(GLib.path_get_dirname(GLib.path_get_dirname(script)));
} catch (error) {
    printerr(error.message);
    System.exit(1);
}
