import hljs from 'highlight.js/lib/common';
import { detectCode, splitTerminalPrompt } from '../src/lib/common/codeDetection.js';
import type { Language } from '../src/lib/database/database.js';
import { Colors, applyTheme, escapeMarkup } from './themeMap.js';

const HIGHLIGHT_CACHE_MAX_ENTRIES = 256;
const HIGHLIGHT_CACHE_MAX_CODE_LEN = 32768;
const HIGHLIGHT_CACHE_MAX_BYTES = 4 * 1024 * 1024;

interface HighlightCacheEntry {
	markup: string;
	language: Language | null;
	size: number;
}

const highlightCache = new Map<string, HighlightCacheEntry>();
let highlightCacheBytes = 0;

function formatLanguage(id: string): Language {
	const name = hljs.getLanguage(id)?.name ?? id;
	return { id, name: id.length < name.length - 3 ? id.charAt(0) + id.slice(1) : name };
}

export function detectLanguage(code: string): Language | null {
	return detectCode(code, hljs);
}

export function highlightCode(code: string, language: string | null, light: boolean) {
	const cacheKey = `${light ? 'L' : 'D'}:${language === null ? -1 : language.length}:${language ?? ''}:${code}`;

	const cached = highlightCache.get(cacheKey);
	if (cached) {
		highlightCache.delete(cacheKey);
		highlightCache.set(cacheKey, cached);
		return { markup: cached.markup, language: cached.language };
	}

	let markup: string;
	let detectedLanguage: Language | null = null;

	if (language === 'shell') {
		const outputColor = light ? Colors['dark_2'] : Colors['light_6'];
		const promptColor = light ? Colors['green_7'] : Colors['green_1'];
		const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
		markup = code
			.split('\n')
			.map((line) => {
				const prompt = splitTerminalPrompt(line);
				if (!prompt) {
					return `<span fgcolor="${outputColor}">${escapeMarkup(line)}</span>`;
				}

				const [prefix, command] = prompt;
				const highlighted = hljs.getLanguage('bash')
					? applyTheme(light, hljs.highlight(command, { language: 'bash' }).value)
					: escapeMarkup(command);
				return `<span fgcolor="${promptColor}">${escapeMarkup(prefix)}</span><span fgcolor="${cmdColor}">${highlighted}</span>`;
			})
			.join('\n');
	} else {
		const lang = language && hljs.getLanguage(language) != null ? language : null;
		const result = lang ? hljs.highlight(code, { language: lang }) : hljs.highlightAuto(code);
		markup = applyTheme(light, result.value);
		detectedLanguage = !lang && result.language ? formatLanguage(result.language) : null;

		if ((lang ?? result.language) === 'bash') {
			const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
			markup = `<span fgcolor="${cmdColor}">${markup}</span>`;
		}
	}

	if (code.length <= HIGHLIGHT_CACHE_MAX_CODE_LEN) {
		const entrySize = (cacheKey.length + markup.length) * 2;
		highlightCache.set(cacheKey, { markup, language: detectedLanguage, size: entrySize });
		highlightCacheBytes += entrySize;

		while (highlightCache.size > HIGHLIGHT_CACHE_MAX_ENTRIES || highlightCacheBytes > HIGHLIGHT_CACHE_MAX_BYTES) {
			const oldestKey = highlightCache.keys().next().value;
			if (oldestKey === undefined) break;
			const oldest = highlightCache.get(oldestKey);
			if (oldest) highlightCacheBytes -= oldest.size;
			highlightCache.delete(oldestKey);
		}
	}

	return { markup, language: detectedLanguage };
}
