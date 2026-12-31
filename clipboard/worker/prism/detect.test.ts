import { expect, test } from 'bun:test';
import hljs from 'highlight.js/lib/common';
import { classify, resolve } from './probe.js';
import { candidates } from './detect.js';
import { fastProbe } from './fast.js';

test('fast classifications agree with the scorer and defer other samples', () => {
	for (const code of ['hola mundo', 'const count = 3;', 'SELECT id FROM notes;',
		'def answer():\n    return 42', 'def greet(name):\n    return name', 'def ready():\n    return True',
		'def empty():\n    return None', 'def greet():\n    return "hello"',
		'```py\nprint(1)\n```', '$ echo hello', '{"a": 1}']) {
		expect(fastProbe(code)).toEqual(classify(code));
	}
	expect(fastProbe('def greet(name):\n    return name.upper()')).toBeUndefined();
});

test('stored aliases still select the same grammar', () => {
	for (const id of hljs.listLanguages()) {
		for (const alias of hljs.getLanguage(id)?.aliases ?? []) {
			expect(resolve(alias)?.id).toBe(id);
		}
	}
	expect(resolve('constructor')).toBeUndefined();
	expect(classify('~~~C#\nvar x = 1;\n~~~')?.id).toBe('c#');
});

test('only uncertain samples require a grammar', () => {
	const samples: string[] = [];
	const rank = (code: string) => {
		samples.push(code);
		return 'sql';
	};
	expect(classify('precio = 12', rank)).toBeNull();
	expect(classify('fn main() { println!("ok"); }', rank)?.id).toBe('rust');
	expect(classify('~~~unknown\nSELECT id FROM notes\n~~~', rank)?.id).toBe('sql');
	expect(samples).toEqual(['SELECT id FROM notes']);
});

test('candidate count and sample length stay bounded', () => {
	const mixed = 'package main\nfunc main() {}\nfn main() {}\nconsole.log(1)\nimport SwiftUI';
	const scores = candidates(mixed).map(choice => choice.score);
	expect(scores).toHaveLength(3);
	expect(scores).toEqual([...scores].sort((a, b) => b - a));
	expect(classify('a'.repeat(10000) + '\nfunc main() {}')).toBeNull();
	expect(classify('a' + '\n'.repeat(9000) + 'b')).toBeNull();
});
