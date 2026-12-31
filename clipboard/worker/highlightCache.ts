import type { Language } from '../src/lib/database/database.js';
import { splitTerminalPrompt } from '../src/lib/common/codeDetection.js';
import { Colors, escapeMarkup } from './themeMap.js';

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

export function renderShell(code: string, light: boolean, render: (command: string) => string) {
	const outputColor = light ? Colors['dark_2'] : Colors['light_6'];
	const promptColor = light ? Colors['green_7'] : Colors['green_1'];
	const cmdColor = light ? Colors['blue_6'] : Colors['blue_1'];
	return code
		.split('\n')
		.map((line) => {
			const prompt = splitTerminalPrompt(line);
			if (!prompt) {
				return `<span fgcolor="${outputColor}">${escapeMarkup(line)}</span>`;
			}

			const [prefix, command] = prompt;
			const highlighted = render(command);
			return `<span fgcolor="${promptColor}">${escapeMarkup(prefix)}</span><span fgcolor="${cmdColor}">${highlighted}</span>`;
		})
		.join('\n');
}

export function cachedHighlight(code: string, language: string | null, light: boolean,
	render: () => { markup: string; language: Language | null }) {
	const cacheKey = `${light ? 'L' : 'D'}:${language === null ? -1 : language.length}:${language ?? ''}:${code}`;

	const cached = highlightCache.get(cacheKey);
	if (cached) {
		highlightCache.delete(cacheKey);
		highlightCache.set(cacheKey, cached);
		return { markup: cached.markup, language: cached.language };
	}

	const { markup, language: detectedLanguage } = render();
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
