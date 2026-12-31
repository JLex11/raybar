import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const [path] = ARGV;
globalThis._ = text => text;
if (GLib.getenv('GIO_USE_VFS') !== 'local')
    throw new Error('Run with GIO_USE_VFS=local to isolate file metadata');
const temp = Gio.File.new_for_path(GLib.dir_make_tmp('spotlight-storage-XXXXXX'));
GLib.setenv('XDG_DATA_HOME', temp.get_path(), true);
GLib.setenv('XDG_CACHE_HOME', temp.get_path(), true);
GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
const source = Gio.SettingsSchemaSource.new_from_directory(path, null, false);
const schema = source.lookup('org.gnome.shell.extensions.spotlight.clipboard', false);
check(schema.get_path() === '/org/gnome/shell/extensions/spotlight/clipboard/', 'Wrong settings path');
const settings = new Gio.Settings({settings_schema: schema});
settings.set_int('emoji-skin-tone', 3);
check(settings.get_int('emoji-skin-tone') === 3, 'Skin tone readback failed');
const image = settings.get_child('image-item');
image.set_boolean('show-image-info', true);
check(image.get_boolean('show-image-info'), 'Image setting readback failed');
const root = Gio.File.new_for_path(path).get_child('clipboard/lib').get_uri();
const {WorkerClient} = await import(root + '/misc/workerClient.js');
const {WorkerSqliteDatabase} = await import(root + '/database/workerSqlite.js');
const {MemoryDatabase} = await import(root + '/database/memory.js');
const {JsonDatabase} = await import(root + '/database/json.js');
const {ClipboardEntryTracker} = await import(root + '/database/entryTracker.js');
const {ClipboardHistory} = await import(root + '/common/settings.js');

const host = {
    path,
    settings,
    uuid: 'spotlight@nin',
    logger: console,
};
const worker = new WorkerClient(host);
host.workerClient = worker;
const images = temp.get_child(host.uuid).get_child('images');
const managed = images.get_child('sample.png');

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

async function exercise(create, persistent) {
    const db = create();
    await db.init();
    check((await db.entries()).length === 0, 'Expected empty test database');
    const entry = await db.insert('Text', 'synthetic');
    check(entry && await db.selectConflict(entry) === entry.id, 'Duplicate detection failed');
    await db.close();
    const reopened = create();
    await reopened.init();
    const entries = await reopened.entries();
    check(persistent ? entries[0]?.content === 'synthetic' : entries.length === 0, 'Persistence mismatch');
    await reopened.clear(ClipboardHistory.Clear);
    check((await reopened.entries()).length === 0, 'Clear failed');
    await reopened.close();
}

async function exerciseRetention(backend, create) {
    const file = temp.get_child(`retention-${backend}.${backend === 'sqlite' ? 'db' : 'json'}`);
    const db = create(file);
    await db.init();
    for (let i = 0; i < 15; i++)
        await db.insert('Text', `retention ${i}`);
    await db.close();
    settings.set_string('database-location', file.get_path());
    settings.set_string('database-backend', backend);
    settings.set_int('history-length', 10);
    const handlers = [];
    const testHost = {
        ...host,
        settings: {
            get_enum: key => settings.get_enum(key),
            get_string: key => settings.get_string(key),
            get_boolean: key => settings.get_boolean(key),
            get_int: key => settings.get_int(key),
            get_child: key => {
                const child = settings.get_child(key);
                return {
                    get_boolean: name => child.get_boolean(name),
                    get_string: name => child.get_string(name),
                    connectObject: (a, b, c, d) => handlers.push(child.connect(a, b), child.connect(c, d)),
                    disconnectObject: () => handlers.splice(0).forEach(id => child.disconnect(id)),
                };
            },
        },
    };
    const tracker = new ClipboardEntryTracker(testHost);
    const entries = await tracker.init();
    check(entries.length === 10, `${backend} returned expired entries`);
    check((await tracker._database.entries()).length === 10, `${backend} failed to prune entries`);
    await tracker.destroy();
    settings.reset('history-length');
}

try {
    await exercise(() => new MemoryDatabase(), false);
    await exercise(() => new JsonDatabase(host, temp.get_child('test.json')), true);
    await exercise(() => new WorkerSqliteDatabase(host, worker, temp.get_child('test.db')), true);
    check(!worker.canSearchDatabase, 'Closed SQLite database remains searchable');
    await exerciseRetention('json', file => new JsonDatabase(host, file));
    await exerciseRetention('sqlite', file => new WorkerSqliteDatabase(host, worker, file));
    const recovery = new WorkerSqliteDatabase(host, worker, temp.get_child('recovery.db'));
    await recovery.init();
    await recovery.entries();
    check(worker.canSearchDatabase, 'Open SQLite database is not searchable');
    await recovery.insert('Text', 'survives restart');
    const active = worker._process;
    worker.setPanelOpen(true);
    worker.suspendIfIdle();
    check(worker._process === active && !worker._idleId, 'Suspended while the panel was open');
    worker.setPanelOpen(false);
    const write = recovery.insert('Text', 'pending at idle');
    worker.suspendIfIdle();
    check(worker._process === active, 'Suspended during a write');
    await write;
    check(worker._idleId, 'Missing worker idle timer');
    worker.suspendIfIdle();
    check(!worker._process && worker.canSearchDatabase, 'Idle worker did not suspend cleanly');
    await worker.detectLanguage('const n = 1;');
    check(worker._databaseNeedsRestore, 'Language detection reopened SQLite');
    worker.suspendIfIdle();
    worker.setPanelOpen(true);
    check(worker._process && worker._reinitPromise, 'Panel did not start restoring the suspended worker');
    const restore = worker._reinitPromise;
    worker.setPanelOpen(true);
    check(worker._reinitPromise === restore, 'Panel started a duplicate restore');
    worker.setPanelOpen(false);
    worker.suspendIfIdle();
    check(worker._process, 'Suspended during history restore');
    const [resumedEntries] = await Promise.all([recovery.entries(), worker.detectLanguage('const n = 1;')]);
    check(resumedEntries.some(entry => entry.content === 'pending at idle'), 'Lost a write across idle');
    check(!worker._databaseNeedsRestore, 'History never reopened SQLite');
    await new Promise((resolve, reject) => active.wait_check_async(null, (process, result) => {
        try {
            resolve(process.wait_check_finish(result));
        } catch (error) {
            reject(error);
        }
    }));
    worker._process.force_exit();
    const deadline = GLib.get_monotonic_time() + 5 * GLib.USEC_PER_SEC;
    while (worker._process && GLib.get_monotonic_time() < deadline) {
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
    }
    check(!worker._process, 'Worker did not exit');
    const [, entries] = await Promise.all([
        worker.detectLanguage('const answer = 42;'),
        recovery.entries(),
    ]);
    check(entries.some(entry => entry.content === 'survives restart'), 'SQLite was not restored');
    await recovery.close();
    check(!worker.canSearchDatabase, 'Database search remains available after close');
    await worker.request('db.init', {path: null});
    worker.suspendIfIdle();
    check(worker._process, 'Suspended an in-memory database');
    await worker.request('db.close', {});
    worker.suspendIfIdle();
    await worker.request('db.close', {});
    check(!worker._process, 'Closing a suspended database restarted the worker');
    const existing = temp.get_child('recovery.db');
    const before = existing.load_contents(null)[1];
    settings.set_string('database-location', existing.get_path());
    settings.set_string('database-backend', 'sqlite');
    let warned = false;
    const unavailable = new ClipboardEntryTracker({
        ...host, workerClient: {isAvailable: false},
        logger: {log() {}, error() {}},
        notificationManager: {warning() { warned = true; }},
    });
    await unavailable.init();
    await unavailable.insert('Text', 'temporary');
    await unavailable.destroy();
    const after = existing.load_contents(null)[1];
    check(warned && settings.get_string('database-backend') === 'sqlite', 'Missing provider went unnoticed');
    check(before.length === after.length && before.every((b, i) => after[i] === b), 'Changed unavailable database');
    check(!temp.get_child('recovery.json').query_exists(null), 'Created a shadow history');
    settings.set_string('database-location', temp.get_child('tracker.json').get_path());
    settings.set_string('database-backend', 'json');
    const tracker = new ClipboardEntryTracker(host);
    await tracker.init();
    const first = await tracker.insert('Text', 'first');
    let refreshed = false;
    first.connect('notify::datetime', () => refreshed = true);
    check(await tracker.insert('Text', 'first') === null, 'Tracker created a duplicate');
    check(refreshed, 'First duplicate did not update the timestamp');
    first.pinned = true;
    first.title = 'Saved title';
    first.metadata = {language: {id: 'javascript', name: 'JavaScript'}};
    first.content = 'updated';
    await Promise.resolve();
    const conflict = await tracker.insert('Text', 'conflict');
    conflict.content = 'updated';
    await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    check(!tracker._entries.has(conflict.id), 'Conflicting content was not removed');
    await tracker.insert('Text', 'transient');
    await tracker.clear(ClipboardHistory.KeepPinnedAndTagged);
    await tracker.destroy();
    const restored = new ClipboardEntryTracker(host);
    const saved = await restored.init();
    check(saved.length === 1 && saved[0].pinned && saved[0].content === 'updated' &&
        saved[0].title === 'Saved title' && saved[0].metadata?.language?.id === 'javascript',
    'Lost tracked property updates');
    const external = temp.get_child('external.png');
    external.create(Gio.FileCreateFlags.NONE, null).close(null);
    await restored.insert('Image', external.get_uri());
    await restored.clear(ClipboardHistory.Clear);
    check(external.query_exists(null), 'Removed an image outside managed storage');
    await restored.destroy();
    check(GLib.get_user_data_dir() === temp.get_path(), 'Storage test not isolated');
    const switching = new ClipboardEntryTracker(host);
    await switching.init();
    await switching.insert('Text', 'retain across switch');
    settings.set_string('database-location', temp.get_child('second.json').get_path());
    await switching.init();
    settings.set_string('database-location', temp.get_child('tracker.json').get_path());
    const original = await switching.init();
    check(original[0]?.content === 'retain across switch', 'Switching databases erased history');
    images.make_directory_with_parents(null);
    managed.create(Gio.FileCreateFlags.NONE, null).close(null);
    const item = await switching.insert('Image', managed.get_uri());
    const group = await switching.insert('Group', 'saved batch', {
        items: [{type: 'Image', content: item.content, metadata: null, title: ''}],
    });
    group.pinned = true;
    await switching.clear(ClipboardHistory.KeepPinnedAndTagged);
    check(managed.query_exists(null), 'Image lost from pinned group');
    await switching.destroy();
    const restarted = new ClipboardEntryTracker(host);
    await restarted.init();
    await restarted.clear(ClipboardHistory.Clear);
    check(!managed.query_exists(null), 'Orphaned group image after clearing history');
    await restarted.destroy();
    print('Storage OK');
} finally {
    worker.destroy();
    function cleanup(folder) {
        const files = folder.enumerate_children('standard::name,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        for (let file; (file = files.next_file(null));) {
            const child = folder.get_child(file.get_name());
            if (file.get_file_type() === Gio.FileType.DIRECTORY)
                cleanup(child);
            else
                child.delete(null);
        }
        files.close(null);
        folder.delete(null);
    }
    cleanup(temp);
}
