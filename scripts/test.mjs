// Spotlight: unit tests for pure-JS modules (evaluator, searchHistory, frecency)
// Run with: node scripts/test.mjs
import assert from 'node:assert/strict';
import {evaluateExpression} from '../lib/calculator/evaluator.js';
import {SearchHistoryManager} from '../lib/popup/behavior/searchHistory.js';
import {queryMode, webSearch} from '../lib/core/queryMode.js';
import {FrecencyStore} from '../lib/core/frecency.js';
import {escapePango, inlineMarkdownToPango, parseMarkdownBlocks} from '../lib/ai/markdown.js';
import {
    buildAgyPersistentCommand,
    buildProviderCommand,
    detectAuthPrompt,
    extractAuthUrl,
    formatAgyStreamInput,
    matchAiPrefixTrigger,
    parseAiQuery,
    parseModelListOutput,
    parseProviderLine,
} from '../lib/ai/providers.js';
import {ChatHistoryStore, MAX_CHATS, MAX_MESSAGES_PER_CHAT} from '../lib/ai/chatStore.js';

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

function testAiMarkdown() {
    assert.equal(escapePango('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
    assert.equal(
        inlineMarkdownToPango('Hello **bold**, *italic*, ~~old~~, [site](https://example.com) and `a < **b**`'),
        'Hello <b>bold</b>, <i>italic</i>, <s>old</s>, <u>site</u> and <tt><span alpha="90%">a &lt; **b**</span></tt>',
    );

    const sample = [
        '# Title',
        '',
        'Intro **text** line',
        'second line',
        '',
        '- item 1',
        '- item 2',
        '',
        '1. first',
        '2. second',
        '',
        '> quoted line',
        '',
        '---',
        '',
        '| Col A | Col B |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '```js',
        'const x = 1;',
    ].join('\n');

    const blocks = parseMarkdownBlocks(sample);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[0].level, 1);
    assert.equal(blocks[0].text, 'Title');
    assert.equal(blocks[1].type, 'paragraph');
    assert.equal(blocks[1].text, 'Intro **text** line\nsecond line');
    assert.equal(blocks[2].type, 'list');
    assert.equal(blocks[2].ordered, false);
    assert.equal(blocks[2].items.length, 2);
    assert.equal(blocks[3].type, 'list');
    assert.equal(blocks[3].ordered, true);
    assert.equal(blocks[4].type, 'quote');
    assert.equal(blocks[4].text, 'quoted line');
    assert.equal(blocks[5].type, 'hr');
    assert.equal(blocks[6].type, 'table');
    assert.deepEqual(blocks[6].headers, ['Col A', 'Col B']);
    assert.deepEqual(blocks[6].rows, [['1', '2']]);
    // Unclosed fence while streaming must still parse as code block
    assert.equal(blocks[7].type, 'code');
    assert.equal(blocks[7].lang, 'js');
    assert.equal(blocks[7].code, 'const x = 1;');

    console.log('OK: ai markdown');
}

function testAiProviders() {
    assert.deepEqual(parseAiQuery('hello', 'agy'), {isAi: false});
    assert.deepEqual(parseAiQuery('? explain git', 'agy'), {
        isAi: true,
        providerId: 'agy',
        explicitProvider: false,
        prompt: 'explain git',
    });
    assert.deepEqual(parseAiQuery('?oc refactor', 'agy'), {
        isAi: true,
        providerId: 'opencode',
        explicitProvider: true,
        prompt: 'refactor',
    });
    assert.deepEqual(parseAiQuery('?cx ', 'agy'), {
        isAi: true,
        providerId: 'codex',
        explicitProvider: true,
        prompt: '',
    });
    assert.deepEqual(matchAiPrefixTrigger('? ', 'agy'), {providerId: 'agy', remainder: ''});
    assert.deepEqual(matchAiPrefixTrigger('?agy hi', 'codex'), {providerId: 'agy', remainder: 'hi'});
    assert.deepEqual(matchAiPrefixTrigger('?opencode test', 'agy'), {providerId: 'opencode', remainder: 'test'});
    assert.deepEqual(matchAiPrefixTrigger('?codex ', 'agy'), {providerId: 'codex', remainder: ''});
    assert.equal(matchAiPrefixTrigger('?oc', 'agy'), null);
    assert.equal(matchAiPrefixTrigger('?', 'agy'), null);

    assert.deepEqual(
        buildProviderCommand('agy', {binaryPath: '/usr/bin/agy', prompt: 'hi', sessionId: 'c1'}),
        ['/usr/bin/agy', '-p', 'hi', '--output-format', 'stream-json', '--effort', 'low', '--disable-slash-commands', '--conversation', 'c1'],
    );
    assert.deepEqual(
        buildProviderCommand('agy', {binaryPath: '/usr/bin/agy', prompt: 'hi', model: 'gemini-helium-low', fastMode: false}),
        ['/usr/bin/agy', '-p', 'hi', '--output-format', 'stream-json', '--model', 'gemini-helium-low'],
    );
    assert.deepEqual(
        buildAgyPersistentCommand({binaryPath: '/usr/bin/agy', model: 'gemini-4-neon-low', fastMode: true}),
        ['/usr/bin/agy', '-p=', '--input-format', 'stream-json', '--output-format', 'stream-json', '--effort', 'low', '--disable-slash-commands', '--model', 'gemini-4-neon-low'],
    );
    assert.deepEqual(
        JSON.parse(formatAgyStreamInput('hello')),
        {event: 'user', message: {content: 'hello'}},
    );
    assert.deepEqual(
        buildProviderCommand('opencode', {binaryPath: 'opencode', prompt: 'hi', sessionId: null, model: 'opencode-go/deepseek-v4.1-flash'}),
        ['opencode', 'run', '--format', 'json', '--archived', '--model', 'opencode-go/deepseek-v4.1-flash', '--', 'hi'],
    );
    assert.deepEqual(
        buildProviderCommand('codex', {binaryPath: 'codex', prompt: 'hi', sessionId: null}),
        ['codex', 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-c', 'model_reasoning_effort="low"', '--', 'hi'],
    );
    assert.deepEqual(
        buildProviderCommand('codex', {binaryPath: 'codex', prompt: '-rf', sessionId: 't1', fastMode: false, model: 'gpt-6.1-terra'}),
        ['codex', 'exec', 'resume', 't1', '--json', '--skip-git-repo-check', '-m', 'gpt-6.1-terra', '--', '-rf'],
    );
    assert.deepEqual(
        parseModelListOutput('agy', 'Fetching available models...\ngemini-4-neon-low\tGemini Neon (Low)\n'),
        [{id: 'gemini-4-neon-low', label: 'Gemini Neon (Low)'}],
    );
    assert.deepEqual(
        parseModelListOutput('opencode', 'info line\nopenai/gpt-6-sol-fast\nopencode-go/hy4-flash\n'),
        [
            {id: 'openai/gpt-6-sol-fast', label: 'openai/gpt-6-sol-fast'},
            {id: 'opencode-go/hy4-flash', label: 'opencode-go/hy4-flash'},
        ],
    );
    assert.deepEqual(
        parseModelListOutput('codex', JSON.stringify({models: [{slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra'}]})),
        [{id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra'}],
    );

    assert.equal(parseProviderLine('agy', 'warning: something'), null);
    assert.deepEqual(
        parseProviderLine('agy', JSON.stringify({event: 'init', conversation_id: 'abc'})),
        {sessionId: 'abc'},
    );
    assert.deepEqual(
        parseProviderLine('agy', JSON.stringify({
            event: 'step_update',
            step_update: {conversation_id: 'abc', step_type: 'agent_response', text_delta: 'ok'},
        })),
        {sessionId: 'abc', delta: 'ok'},
    );
    assert.deepEqual(
        parseProviderLine('opencode', JSON.stringify({
            type: 'text',
            sessionID: 'ses_1',
            part: {type: 'text', text: 'hello'},
        })),
        {sessionId: 'ses_1', delta: 'hello'},
    );
    assert.deepEqual(
        parseProviderLine('codex', JSON.stringify({type: 'thread.started', thread_id: 'thr_1'})),
        {sessionId: 'thr_1'},
    );
    assert.deepEqual(
        parseProviderLine('codex', JSON.stringify({
            type: 'item.completed',
            item: {type: 'agent_message', text: 'final answer'},
        })),
        {fullText: 'final answer'},
    );

    assert.equal(detectAuthPrompt('Authentication required. Please visit the URL to log in:'), 'Authentication required. Press Ctrl+K → Continue in Terminal to sign in.');
    assert.equal(detectAuthPrompt('Or, paste the authorization code here and press Enter:'), 'Authentication required. Press Ctrl+K → Continue in Terminal to sign in.');
    assert.equal(detectAuthPrompt('Please run codex login first'), 'Authentication required. Press Ctrl+K → Continue in Terminal to sign in.');
    assert.equal(detectAuthPrompt('{"event":"init"}'), null);
    assert.equal(detectAuthPrompt('Normal output line'), null);
    assert.equal(
        extractAuthUrl('  Visit https://accounts.google.com/o/oauth2/auth?client_id=abc&state=1).'),
        'https://accounts.google.com/o/oauth2/auth?client_id=abc&state=1',
    );
    assert.equal(extractAuthUrl('No link here'), null);

    console.log('OK: ai providers');
}

function testAiChatStore() {
    let persisted = [{
        id: 'old-stream',
        providerId: 'agy',
        sessionId: 's0',
        title: 'Interrupted',
        messages: [{role: 'user', text: 'q'}, {role: 'assistant', text: 'partial'}],
        status: 'streaming',
        updatedAt: 100,
    }];
    const store = new ChatHistoryStore({
        loadFn: () => persisted,
        saveFn: chats => { persisted = JSON.parse(JSON.stringify(chats)); },
    });

    assert.equal(store.get('old-stream').status, 'done');

    const chat = store.createChat('agy', 'First question', 200);
    store.setAuthState(chat.id, {required: true, url: 'https://example.com/auth', submitted: false});
    assert.equal(store.get(chat.id).auth.url, 'https://example.com/auth');
    assert.equal(store.get(chat.id).statusText, 'Waiting for sign-in…');
    store.setSessionId(chat.id, 'conv-1');
    store.appendAssistantDelta(chat.id, 'Hel');
    assert.equal(store.get(chat.id).auth, null);
    store.appendAssistantDelta(chat.id, 'lo');
    assert.equal(store.get(chat.id).messages[1].text, 'Hello');
    store.finishTurn(chat.id);
    assert.equal(store.get(chat.id).status, 'done');

    store.appendUserTurn(chat.id, 'Follow up', 300);
    store.setAssistantText(chat.id, 'Updated full answer');
    store.finishTurn(chat.id);
    assert.equal(store.get(chat.id).messages.length, 4);
    assert.equal(store.get(chat.id).messages[3].text, 'Updated full answer');

    for (let i = 0; i < MAX_CHATS + 5; i++)
        store.createChat('codex', `Prompt ${i}`, 1000 + i);
    assert.equal(store.list().length, MAX_CHATS);

    const longChat = store.createChat('agy', 'Start', 2000);
    for (let i = 0; i < MAX_MESSAGES_PER_CHAT; i++) {
        store.appendUserTurn(longChat.id, `Turn ${i}`, 2001 + i);
        store.finishTurn(longChat.id);
    }
    assert.equal(store.get(longChat.id).messages.length, MAX_MESSAGES_PER_CHAT);

    store.deleteChat(longChat.id);
    assert.equal(store.get(longChat.id), null);
    store.clearAll();
    assert.equal(store.list().length, 0);

    console.log('OK: ai chatStore');
}

function testQueryMode() {
    const prefs = {aiEnabled: true, calculatorEnabled: true, windowSwitcherEnabled: true, unifiedResultsEnabled: true};
    for (const [query, mode] of [
        ['   ', 'home'], [' ?cx', 'ai'], ['.term', 'windows'], [' >', 'commands'],
        ['P  repo', 'projects'], ['p', 'unified'], ['=2', 'calc'], ['test', 'unified'],
    ])
        assert.equal(queryMode(query, prefs), mode);
    for (const query of ['?cx', '.term', '=2', 'test'])
        assert.equal(queryMode(query, {}), 'overview');
    assert.equal(webSearch('  GH  a+b #1 ').uri, 'https://github.com/search?q=a%2Bb%20%231');
    assert.deepEqual(webSearch('ddg '), {label: 'DuckDuckGo', uri: null});
    assert.equal(webSearch('constructor test'), null);
    assert.equal(webSearch('p project'), null);
    console.log('OK: query modes and web shortcuts');
}

testQueryMode();
testEvaluator();
testSearchHistory();
testFrecency();
testAiMarkdown();
testAiProviders();
testAiChatStore();
console.log('ALL TESTS PASSED');
