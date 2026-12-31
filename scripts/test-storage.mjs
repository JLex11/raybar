import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

const [path] = ARGV;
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
image.set_boolean('ocr-enabled', false);
check(!image.get_boolean('ocr-enabled'), 'OCR readback failed');
const root = Gio.File.new_for_path(path).get_child('clipboard/lib').get_uri();
const {BunWorkerClient} = await import(root + '/misc/bunWorker.js');
const {BunSqliteDatabase} = await import(root + '/database/bunSqlite.js');
const {MemoryDatabase} = await import(root + '/database/memory.js');
const {JsonDatabase} = await import(root + '/database/json.js');
const {ClipboardEntryTracker} = await import(root + '/database/entryTracker.js');
const {ClipboardHistory} = await import(root + '/common/settings.js');

const host = {
    path,
    settings,
    uuid: 'spotlight@nin',
    logger: console,
    fallbackToLocalHljs() {
        throw new Error('Unexpected worker fallback');
    },
};
const worker = new BunWorkerClient(host);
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

try {
    await exercise(() => new MemoryDatabase(), false);
    await exercise(() => new JsonDatabase(host, temp.get_child('test.json')), true);
    await exercise(() => new BunSqliteDatabase(host, worker, temp.get_child('test.db')), true);
    if (GLib.getenv('TEST_GDA')) {
        const {default: Gda} = await import('gi://Gda?version=' + GLib.getenv('TEST_GDA'));
        const {GdaDatabase} = await import(root + '/database/gda.js');
        await exercise(() => new GdaDatabase(host, Gda, temp.get_child('gda.db')), true);
    }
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
    await tracker.insert('Text', 'transient');
    await tracker.clear(ClipboardHistory.KeepPinnedAndTagged);
    await tracker.destroy();
    const restored = new ClipboardEntryTracker(host);
    const saved = await restored.init();
    check(saved.length === 1 && saved[0].pinned && saved[0].content === 'first', 'Lost pinned item');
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
