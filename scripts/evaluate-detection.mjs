import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {examples as fixtures} from './detection-fixtures.mjs';
import {examples as extraCases} from './detection-extra.mjs';
import {examples as validation} from './detection-validation.mjs';

const examples = [...fixtures, ...extraCases, ...validation];

const [oldDir, newDir, ...extra] = process.argv.slice(2);
if (!oldDir || !newDir || extra.length) {
    console.error('Usage: node scripts/evaluate-detection.mjs OLD_WORKER_DIR NEW_WORKER_DIR');
    process.exit(2);
}

async function evaluate(directory) {
    const dataHome = mkdtempSync(join(tmpdir(), 'spotlight-detection-'));
    const child = spawn('gjs', ['-m', join(resolve(directory), 'worker.js')], {
        env: {...process.env, XDG_DATA_HOME: dataHome},
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const closed = once(child, 'close');
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 120000);
    try {
        const ready = await lines.next();
        assert(!ready.done, `Worker exited before ready: ${directory}`);
        assert.equal(JSON.parse(ready.value).event, 'ready', `Unexpected startup message: ${directory}`);
        const result = [];
        for (let i = 0; i < examples.length; i++) {
            child.stdin.write(JSON.stringify({id: i + 1, op: 'hljs.detect', params: {code: examples[i].code}}) + '\n');
            const line = await lines.next();
            assert(!line.done, `Worker exited during ${examples[i].label}: ${directory}`);
            const response = JSON.parse(line.value);
            assert.equal(response.id, i + 1, `Unexpected response ID: ${directory}`);
            assert(response.ok, `${directory}: ${response.error}`);
            result.push(response.result.language?.id ?? null);
        }
        child.stdin.end();
        const [code, signal] = await closed;
        assert.equal(code, 0, `Worker failed: ${directory} (signal ${signal})`);
        return result;
    } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null)
            child.kill();
        await closed.catch(() => {});
        rmSync(dataHome, {recursive: true, force: true});
    }
}

const show = id => id ?? '(none)';
try {
    const oldResults = await evaluate(oldDir);
    const newResults = await evaluate(newDir);
    const groups = new Map();
    const regressions = [];
    const improvements = [];
    const otherChanges = [];
    const unchangedErrors = [];
    examples.forEach((example, i) => {
        const oldCorrect = oldResults[i] === example.expected;
        const newCorrect = newResults[i] === example.expected;
        const counts = groups.get(example.group) ?? {total: 0, old: 0, next: 0};
        counts.total++;
        counts.old += Number(oldCorrect);
        counts.next += Number(newCorrect);
        groups.set(example.group, counts);
        const detail = `${example.label}: expected ${show(example.expected)}, old ${show(oldResults[i])}, new ${show(newResults[i])} | ${JSON.stringify(example.code)}`;
        if (oldCorrect && !newCorrect) regressions.push(detail);
        else if (!oldCorrect && newCorrect) improvements.push(detail);
        else if (oldResults[i] !== newResults[i]) otherChanges.push(detail);
        else if (!newCorrect) unchangedErrors.push(detail);
    });
    const pct = (n, total) => `${n}/${total} (${(n / total * 100).toFixed(1)}%)`;
    let oldTotal = 0, newTotal = 0;
    console.log('Group\tOld accuracy\tNew accuracy');
    for (const [group, counts] of groups) {
        oldTotal += counts.old;
        newTotal += counts.next;
        console.log(`${group}\t${pct(counts.old, counts.total)}\t${pct(counts.next, counts.total)}`);
    }
    console.log(`TOTAL\t${pct(oldTotal, examples.length)}\t${pct(newTotal, examples.length)}`);
    for (const [title, details] of [['Regressions', regressions], ['Improvements', improvements], ['Other changed predictions', otherChanges], ['Unchanged errors', unchangedErrors]]) {
        console.log(`\n${title}: ${details.length}`);
        for (const detail of details) console.log(`  ${detail}`);
    }
    if (regressions.length) process.exitCode = 1;
} catch (error) {
    console.error(error);
    process.exitCode = 2;
}
