// SPDX-License-Identifier: GPL-3.0-or-later
import { languages } from './prism.js';
import { highlightKnown } from './preview.js';

export async function detectLanguage(code: string) {
	return (await import('./classic.js')).detectLanguage(code);
}

export async function highlightCode(code: string, language: string | null, light: boolean) {
	if (!language || !Object.hasOwn(languages, language) || code.includes('\u00a0'))
		return (await import('./classic.js')).highlightCode(code, language, light);
	return highlightKnown(code, language, light);
}
