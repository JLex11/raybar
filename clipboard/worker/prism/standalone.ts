// SPDX-License-Identifier: GPL-3.0-or-later
import { resolve } from './codeDetection.js';
import { languages } from './prism.js';
import type { Candidate } from './probe.js';
import { evidence, highlightKnown } from './preview.js';
import { escapeMarkup } from '../themeMap.js';

function rank(sample: string, choices: Candidate[]) {
	let best = 4;
	let winner = null;
	for (const {language, score} of choices) {
		// Two distinct syntax tokens can corroborate a weak signal.
		if (score + 2 <= best) break;
		const total = score + evidence(sample.slice(0, 2048), language);
		if (total > best) {
			best = total;
			winner = language;
		}
	}
	return winner;
}

export async function detectLanguage(code: string) {
	const { classify } = await import('./scorer.js');
	const result = classify(code);
	if (result !== undefined) return result;
	await import('./prism-extra.js');
	return classify(code, rank) ?? null;
}

export async function highlightCode(code: string, language: string | null, light: boolean) {
	if (language && Object.hasOwn(languages, language))
		return highlightKnown(code, language, light);
	const explicit = language && resolve(language);
	const detected = explicit ? null : await detectLanguage(code);
	const id = explicit ? explicit.id : detected && resolve(detected.id)?.id;
	if (!id || id === 'plaintext') return { markup: escapeMarkup(code), language: null };
	const { markup } = await highlightKnown(code, id, light);
	return { markup, language: detected };
}
