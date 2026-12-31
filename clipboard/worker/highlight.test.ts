import { describe, expect, test } from 'bun:test';
import hljs from 'highlight.js/lib/common';

import { detectLanguage, highlightCode } from './highlight.js';
import { availableLanguages } from './highlightLanguages.js';

describe('worker highlighting', () => {
	test('catalog matches the bundled languages and their names', () => {
		const expected = hljs.listLanguages()
			.map((id) => ({ id, name: hljs.getLanguage(id)?.name ?? id }))
			.sort((a, b) => a.name.localeCompare(b.name));
		expect(availableLanguages).toEqual(expected);
	});

	test('detects and highlights code, including repeated and shell requests', () => {
		expect(detectLanguage('def f():\n    return 1')?.id).toBe('python');
		const result = highlightCode('const x = 1;', 'javascript', false);
		expect(result.markup).toContain('<span');
		expect(highlightCode('const x = 1;', 'javascript', false)).toEqual(result);
		expect(highlightCode('$ echo "hi"\nhi', 'shell', true).markup).toContain('fgcolor');
		expect(highlightCode('const x = 1;', null, false).language).not.toBeNull();
	});
});
