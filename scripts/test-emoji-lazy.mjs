import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const workerDir = process.argv[2];
assert(workerDir, 'Pass the built worker directory');
const temp = mkdtempSync(join(tmpdir(), 'spotlight-emoji-lazy-'));

try {
    for (const [mode, data] of [['emoji', 'emojiData.json'], ['kaomoji', 'kaomojiData.json']]) {
        const dir = join(temp, data);
        // Each run has only the requested catalog; importing the other must fail.
        mkdirSync(dir);
        for (const file of ['emoji.js', data])
            copyFileSync(join(resolve(workerDir), file), join(dir, file));
        writeFileSync(join(dir, 'check.js'), `
            import {queryEmojis} from './emoji.js';
            const params = {mode: '${mode}', category: 'recent', query: '', skinTone: 3};
            const recent = await queryEmojis(params, []);
            if (!recent.items.length || recent.items.some(item => item.kind !== params.mode))
                throw new Error('Recent items missing or incorrect');
            const query = params.mode === 'emoji' ? 'perro' : 'happy';
            const search = await queryEmojis({...params, query}, []);
            if (!search.items.length) throw new Error('Search results missing');
        `);
        const result = spawnSync('gjs', ['-m', join(dir, 'check.js')], {encoding: 'utf8'});
        assert.equal(result.status, 0, result.stderr || result.error?.message);
    }
    console.log('Emoji and kaomoji catalogs load independently');
} finally {
    rmSync(temp, {recursive: true, force: true});
}
