// Spotlight: unit tests for pure-JS modules (evaluator, searchHistory, frecency)
// Run with: node scripts/test.mjs
import assert from 'node:assert/strict';
import {evaluateExpression} from '../lib/calculator/evaluator.js';
import {SearchHistoryManager} from '../lib/popup/behavior/searchHistory.js';
import {FrecencyStore} from '../lib/core/frecency.js';

function testEvaluator() {
    assert.equal(evaluateExpression('2 + 3 * 4').formatted, '14');
    assert.equal(evaluateExpression('10 % 3').formatted, '1');
    assert.equal(evaluateExpression('15% of 200').formatted, '30');
    assert.equal(evaluateExpression('100 + 20%').formatted, '120');
    assert.equal(evaluateExpression('32px to rem').formatted, '2 rem');
    assert.equal(evaluateExpression('0xff to dec').formatted, '255');
    assert.equal(evaluateExpression('192.168.1.1'), null);
    assert.equal(evaluateExpression('2026-12-27'), null);
    assert.equal(evaluateExpression('2026-12-27', {explicit: true})?.formatted, '1987');

    // Dev utilities
    const uuid = evaluateExpression('uuid');
    assert.match(uuid.formatted, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const nowTs = evaluateExpression('now');
    assert.match(nowTs.formatted, /^\d{10,}$/);
    assert.equal(evaluateExpression('timestamp 0').formatted, '1970-01-01T00:00:00.000Z');
    assert.equal(evaluateExpression('epoch 1700000000').formatted, '2023-11-14T22:13:20.000Z');

    assert.equal(evaluateExpression('b64 hello world').formatted, 'aGVsbG8gd29ybGQ=');
    assert.equal(evaluateExpression('b64d aGVsbG8gd29ybGQ=').formatted, 'hello world');
    assert.equal(evaluateExpression('b64 café').formatted, 'Y2Fmw6k=');
    assert.equal(evaluateExpression('b64d Y2Fmw6k=').formatted, 'café');

    assert.equal(evaluateExpression('url a b&c=d').formatted, 'a%20b%26c%3Dd');
    assert.equal(evaluateExpression('urld a%20b%26c%3Dd').formatted, 'a b&c=d');

    assert.equal(evaluateExpression('chmod 755').formatted, 'rwxr-xr-x');
    assert.equal(evaluateExpression('chmod rwxr-xr-x').formatted, '0755');

    const hex = evaluateExpression('#0a84ff');
    assert.equal(hex.copyText, 'rgb(10, 132, 255)');
    assert.ok(hex.formatted.includes('hsl(210, 100%, 52%)'));
    assert.equal(evaluateExpression('rgb(10, 132, 255)').formatted, '#0a84ff');

    console.log('OK: evaluator + dev utilities');
}

function testSearchHistory() {
    const store = {'search-history-enabled': true, 'search-history': []};
    const settings = {
        get_boolean: k => store[k],
        get_strv: k => [...store[k]],
        set_strv: (k, v) => { store[k] = [...v]; },
    };
    let text = '';
    const entry = {
        get_text: () => text,
        set_text: t => { text = t; },
        clutter_text: {set_cursor_position() {}, set_selection() {}},
    };
    const h = new SearchHistoryManager(settings);
    h.record('a');
    h.record('.chrome');
    assert.deepEqual(store['search-history'], []);
    h.record('firefox');
    h.record('calc');
    h.record('FIREFOX');
    assert.deepEqual(store['search-history'], ['FIREFOX', 'calc']);
    for (let i = 0; i < 25; i++)
        h.record(`q-${i}`);
    assert.equal(store['search-history'].length, 20);
    assert.equal(h.stepUp(entry), true);
    assert.equal(text, 'q-24');
    assert.equal(h.stepDown(entry), true);
    assert.equal(text, '');
    console.log('OK: searchHistory');
}

function testFrecency() {
    const store = {'frecency-scores': '{}'};
    const settings = {
        get_string: k => store[k],
        set_string: (k, v) => { store[k] = v; },
    };
    const f = new FrecencyStore(settings);
    const t0 = 1_700_000_000_000;
    f.record('app:code', t0);
    f.record('app:code', t0 + 1000);
    assert.equal(f.getScore('app:code', t0 + 2000), 2.0);
    assert.ok(f.getScore('app:code', t0 + 10 * 24 * 3600 * 1000) < 1.0);
    for (let i = 0; i < 120; i++)
        f.record(`item:${i}`, t0 + i * 1000);
    assert.ok(Object.keys(JSON.parse(store['frecency-scores'])).length <= 100);
    console.log('OK: frecency');
}

testEvaluator();
testSearchHistory();
testFrecency();
console.log('ALL TESTS PASSED');
