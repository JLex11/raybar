// SPDX-License-Identifier: GPL-3.0-or-later
import { cachedHighlight, renderShell } from '../highlightCache.js';
import { Colors, escapeMarkup, themeAttributes } from '../themeMap.js';
import { Prism, components, dependencies, languages } from './prism.js';

declare const PRISM_DIRECT: boolean;
type Token = string | Token[] | { type: string; content: Token; alias?: string | string[] };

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
	'deleted-sign': 'deletion', 'deleted-arrow': 'deletion', 'inserted-sign': 'addition',
	'inserted-arrow': 'addition', target: 'section', 'builtin-target': 'built_in', title: 'section',
}));

function attributes(type: string, light: boolean) {
	return themeAttributes(light, aliases.get(type) ?? type);
}

function tokenize(code: string, language: string): Token[] {
	// PHP templates and embedded JavaScript use these hooks to restore placeholders.
	const env = { code, language, grammar: Prism.languages[language], tokens: [] as Token[] };
	Prism.hooks.run('before-tokenize', env);
	env.tokens = Prism.tokenize(env.code, env.grammar);
	Prism.hooks.run('after-tokenize', env);
	return env.tokens;
}

function pango(token: Token, light: boolean): string {
	if (typeof token === 'string') return escapeMarkup(token);
	if (Array.isArray(token)) {
		let output = '';
		for (const child of token) output += pango(child, light);
		return output;
	}
	let content = token.content;
	// Prism normally highlights fenced Markdown in an HTML-only wrap hook.
	if (token.type === 'code-block' && token.alias && typeof content === 'string') {
		const names = Array.isArray(token.alias) ? token.alias : [token.alias];
		const id = names.find(name => name.startsWith('language-'))?.slice(9);
		if (id && Object.hasOwn(Prism.languages, id) && typeof Prism.languages[id] === 'object')
			content = tokenize(content, id);
	}
	const style = attributes(token.type, light);
	const text = pango(content, light);
	return style ? `<span ${style}>${text}</span>` : text;
}

function render(code: string, id: string, light: boolean) {
	if (PRISM_DIRECT) return pango(tokenize(code, id), light);
	const html = Prism.highlight(code, Prism.languages[id], id);
	return html.replace(/<span class="token ([\w-]+)[^>]*>/g, (_tag: string, type: string) =>
		`<span ${attributes(type, light)}>`);
}

export async function highlightKnown(code: string, language: string, light: boolean) {
	const grammar = languages[language];
	if ((!Object.hasOwn(components, grammar) && grammar !== 'plaintext') ||
		(grammar === 'javascript' && /[`<]/.test(code)))
		await import('./prism-extra.js');
	return cachedHighlight(code, language, light, () => {
		const id = prepare(grammar, code);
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

export function evidence(code: string, language: string) {
	const id = prepare(languages[language], code);
	const kinds = new Set<string>();
	for (const token of tokenize(code, id)) {
		if (typeof token === 'string' || Array.isArray(token)) continue;
		if (['keyword', 'builtin', 'class-name', 'directive', 'property', 'tag', 'selector',
			'atrule', 'key', 'function', 'macro', 'important'].includes(token.type))
			kinds.add(token.type);
	}
	return Math.min(2, kinds.size);
}
