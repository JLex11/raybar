import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const [, , program, image] = process.argv;
assert(program, 'Pass the worker path');
const folder = mkdtempSync(join(tmpdir(), 'spotlight-test-'));
const path = join(folder, 'history.db');
const native = basename(program) === 'spotlight-worker';
const child = spawn(native ? resolve(program) : 'gjs', native ? [] : ['-m', resolve(program)], {
    env: {...process.env, XDG_DATA_HOME: folder},
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 30000,
});
const exited = once(child, 'close');
const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
let id = 0;
async function request(op, params = {}) {
    child.stdin.write(JSON.stringify({id: ++id, op, params}) + '\n');
    const {value} = await lines.next();
    assert(value, `Unexpected EOF during ${op}`);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    assert(response.ok, `${op} failed: ${response.error}`);
    return response.result;
}

const insert = async (type, content, metadata = null) =>
    (await request('db.insert', {type, content, metadata, datetime: new Date().toISOString()})).entry;
const search = query => request('db.search', {
    query, pinned: false, excludePinned: false, tag: null, excludeTagged: false, type: null,
});
const picker = (mode, query) => request('emoji.query', {
    mode, query, category: 'recent', skinTone: 0, limit: 12,
});

try {
    assert.equal(JSON.parse((await lines.next()).value).event, 'ready');
    assert((await request('ping')).ok);
    assert.deepEqual((await request('db.init', {path})).entries, []);
    const text = await insert('Text', 'Informe mensual');
    assert.equal((await request('db.selectConflict', {type: 'Text', content: text.content})).id, text.id);
    await request('db.updateProperty', {id: text.id, property: 'pinned', value: true});
    const group = await insert('Group', 'batch', {items: [text]});
    await request('db.updateProperty', {id: group.id, property: 'tag', value: 'blue'});
    assert.deepEqual((await search('type:text informe')).ids, [text.id]);
    assert.deepEqual((await search('tag:blue')).ids, [group.id]);
    assert.deepEqual((await search('type:text /MENSUAL/i')).ids, [text.id]);

    const code = 'function sum(a, b) { return a + b; }';
    const {languages} = await request('hljs.listLanguages');
    for (const {id} of languages) {
        const result = await request('hljs.detect', {code: `~~~${id}\nprint(1)\n~~~`});
        assert.equal(result.language?.id ?? null, id === 'plaintext' ? null : id);
    }
    for (const [sample, expected] of [
        ['def foo():\n    return True', 'python'],
        ['~~~js\nconsole.log("ok");\n~~~', 'js'],
        ['~~~py\nprint(1)\n~~~', 'py'],
        ['~~~unknown\nconst x = 1;\n~~~', 'javascript'],
        ['~~~txt\nconst x = 1;\n~~~', null],
        ['fn main() { let mut s = String::new(); println!("{}",s); }', 'rust'],
        ['Contactos: Ana <ana@example.com>; Bob <bob@example.com>', null],
        ['precio = 12', null], ['foo(x)', null], ['🙂😀', null],
        ['a'.repeat(10001) + '\nconst y = 1;', null],
    ]) {
        const result = await request('hljs.detect', {code: sample});
        assert.equal(result.language?.id ?? null, expected, sample.slice(0, 50));
    }
    assert((await request('hljs.detect', {code})).language);
    assert.match((await request('hljs.highlight', {code, language: 'javascript', light: false})).markup, /<span/);
    const dog = (await picker('emoji', 'perro')).items[0];
    assert((await picker('emoji', 'dog')).items.some(item => item.char === dog.char));
    assert((await picker('kaomoji', 'happy')).items.length > 0);
    await request('emoji.recordUsage', {char: dog.baseChar, kind: 'emoji'});
    await request('db.close');
    assert.deepEqual((await request('db.init', {path, skipEntries: true})).entries, []);
    assert.ok((await request('db.entries')).entries.length);
    await request('db.close');
    const {entries} = await request('db.init', {path});
    assert.equal(entries.find(item => item.id === group.id).metadata.items[0].content, text.content);
    assert.equal((await picker('emoji', '')).items[0].baseChar, dog.baseChar);
    assert.equal((await request('img.info', {path: join(folder, 'missing')})).exists, false);
    if (image)
        assert((await request('img.info', {path: resolve(image)})).width > 32);
    const picture = await insert('Image', pathToFileURL(join(folder, 'private-filename.png')).href);
    await request('db.updateProperty', {id: picture.id, property: 'title', value: 'Landscape'});
    assert.deepEqual((await search('landscape')).ids, [picture.id]);
    assert.deepEqual((await search('type:image la')).ids, [picture.id]);
    assert.deepEqual((await search('private')).ids, []);
    assert((await request('db.delete', {id: picture.id})).deleted);
    for (let i = 0; i < 100; i++)
        await insert('Text', `Sample ${i}`);
    for (const [name, query] of [['FTS', () => search('mensual')], ['emoji', () => picker('emoji', 'perro')]]) {
        const times = [];
        for (let i = 0; i < 50; i++) {
            const start = performance.now();
            await query();
            times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        console.log(`${name} p50 ${times[24].toFixed(3)} ms, p95 ${times[47].toFixed(3)} ms`);
    }
    assert.equal((await request('db.deleteOldest', {offset: 1, olderThanMinutes: 0})).deleted.length, 99);
    assert.equal((await request('db.clear', {keepPinnedAndTagged: true})).deleted.length, 1);
    assert.equal((await request('db.entries')).entries.length, 2);
    await request('db.close');
    assert.deepEqual((await request('db.init', {path: null})).entries, []);
    await request('db.close');
    child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
    console.log(`Worker OK (${id} requests)`);
} finally {
    if (child.exitCode === null)
        child.kill();
    await exited;
    rmSync(folder, {recursive: true, force: true});
}
