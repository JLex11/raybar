import type { HLJSApi, LanguageFn } from 'highlight.js';
import { availableLanguages } from './highlightLanguages.js';
import { detectCode } from '../src/lib/common/codeDetection.js';
import type { Language } from '../src/lib/database/database.js';
import { cachedHighlight, renderShell } from './highlightCache.js';
import { Colors, applyTheme } from './themeMap.js';

// Bun bundles these literal imports as local factories. Keep common's registration
// order intact for auto-detection, where ties depend on that order.
declare function require(path: 'highlight.js/lib/core' | 'highlight.js/lib/common'): HLJSApi;
declare function require(path: `highlight.js/lib/languages/${string}`): LanguageFn;

const grammars = new Map<string, () => LanguageFn>([
	['xml', () => require('highlight.js/lib/languages/xml')],
	['css', () => require('highlight.js/lib/languages/css')],
	['graphql', () => require('highlight.js/lib/languages/graphql')],
	['javascript', () => require('highlight.js/lib/languages/javascript')],
	['typescript', () => require('highlight.js/lib/languages/typescript')],
	['bash', () => require('highlight.js/lib/languages/bash')],
	['json', () => require('highlight.js/lib/languages/json')],
	['python', () => require('highlight.js/lib/languages/python')],
	['sql', () => require('highlight.js/lib/languages/sql')],
]);

let partial: HLJSApi | undefined;
let full: HLJSApi | undefined;

function allLanguages(): HLJSApi {
	partial = undefined;
	return full ??= require('highlight.js/lib/common');
}

function highlighter(language: string | null): HLJSApi {
	if (full) return full;
	if (!language) return allLanguages();
	const id = language === 'shell' ? 'bash' : language;
	if (!grammars.has(id)) return allLanguages();
	partial ??= require('highlight.js/lib/core').newInstance();
	if (partial.getLanguage(id)) return partial;
	// XML, tagged templates and JSX can embed the other web grammars.
	const ids = ['xml', 'javascript', 'typescript'].includes(id)
		? ['xml', 'css', 'graphql', 'javascript', id] : [id];
	for (const name of ids) {
		if (!partial.getLanguage(name)) partial.registerLanguage(name, grammars.get(name)!());
	}
	return partial;
}

function formatLanguage(id: string): Language {
	const name = allLanguages().getLanguage(id)?.name ?? id;
	return { id, name: id.length < name.length - 3 ? id.charAt(0) + id.slice(1) : name };
}

export function detectLanguage(code: string): Language | null {
	return detectCode(code, {
		getLanguage: id => availableLanguages.find(lang => lang.id === id) ?? allLanguages().getLanguage(id),
		highlightAuto: sample => allLanguages().highlightAuto(sample),
	});
}

export function highlightCode(code: string, language: string | null, light: boolean) {
	return cachedHighlight(code, language, light, () => {
		const hljs = highlighter(language);
		if (language === 'shell') {
			const markup = renderShell(code, light, command => applyTheme(light, hljs.highlight(command, { language: 'bash' }).value));
			return { markup, language: null };
		}
		const lang = language && hljs.getLanguage(language) != null ? language : null;
		const result = lang ? hljs.highlight(code, { language: lang }) : hljs.highlightAuto(code);
		let markup = applyTheme(light, result.value);
		const detectedLanguage = !lang && result.language ? formatLanguage(result.language) : null;

		if ((lang ?? result.language) === 'bash') {
			const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
			markup = `<span fgcolor="${cmdColor}">${markup}</span>`;
		}
		return { markup, language: detectedLanguage };
	});
}
