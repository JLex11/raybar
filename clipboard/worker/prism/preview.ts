// SPDX-License-Identifier: GPL-3.0-or-later
import { cachedHighlight, renderShell } from '../highlightCache.js';
import { Colors, escapeMarkup, themeAttributes } from '../themeMap.js';
import { Prism, components, dependencies, languages } from './prism.js';

const loaded = new Set<string>();
function load(id: string) {
	if (loaded.has(id) || id === 'plaintext') return;
	loaded.add(id);
	for (const dep of dependencies[id]) load(dep);
	components[id]();
}

function prepare(id: string, code: string) {
	if (['markup', 'php', 'markdown'].includes(id)) {
		load('css');
		load('javascript');
	}
	if (id === 'javascript' || id === 'typescript') {
		if (code.includes('`') || id === 'typescript') load('js-templates');
		if (/<[A-Za-z][^>]*\/?\s*>/.test(code)) id = id === 'javascript' ? 'jsx' : 'tsx';
	}
	if (id === 'markdown') {
		for (const [, name] of code.matchAll(/^(?:`{3,}|~{3,})([\w-]+)/gm)) {
			if (name && Object.hasOwn(languages, name)) load(languages[name]);
		}
	}
	load(id);
	return id;
}

const aliases = new Map(Object.entries({
	boolean: 'literal', constant: 'literal', builtin: 'built_in', regex: 'regexp',
	'class-name': 'type', 'attr-name': 'attr', 'attr-value': 'string', char: 'string',
	selector: 'selector-tag', 'template-string': 'string', inserted: 'addition',
	deleted: 'deletion', italic: 'emphasis', bold: 'strong', url: 'link', prolog: 'meta',
}));

function attributes(type: string, light: boolean) {
	return themeAttributes(light, aliases.get(type) ?? type);
}

function render(code: string, id: string, light: boolean) {
	const html = Prism.highlight(code, Prism.languages[id], id);
	return html.replace(/<span class="token ([\w-]+)[^>]*>/g, (_tag: string, type: string) =>
		`<span ${attributes(type, light)}>`);
}

export async function detectLanguage(code: string) {
	return (await import('./classic.js')).detectLanguage(code);
}

export async function highlightCode(code: string, language: string | null, light: boolean) {
	// Preserve automatic scoring, unknown languages and aliases in the reference engine.
	if (!language || !Object.hasOwn(languages, language) || code.includes('\u00a0'))
		return (await import('./classic.js')).highlightCode(code, language, light);

	return cachedHighlight(code, language, light, () => {
		const id = prepare(languages[language], code);
		const cmdColor = light ? Colors.blue_6 : Colors.blue_1;
		let markup: string;
		if (language === 'shell') {
			markup = renderShell(code, light, cmd => render(cmd, 'bash', light));
		} else if (language === 'python-repl') {
			markup = code.split('\n').map(line => /^(>>>|\.\.\.) /.test(line)
				? escapeMarkup(line.slice(0, 4)) + render(line.slice(4), 'python', light)
				: escapeMarkup(line)).join('\n');
		} else {
			markup = render(code, id, light);
			if (language === 'bash') markup = `<span fgcolor="${cmdColor}">${markup}</span>`;
		}
		return { markup, language: null };
	});
}
