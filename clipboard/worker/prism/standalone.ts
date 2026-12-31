// SPDX-License-Identifier: GPL-3.0-or-later
import { classify, resolve } from './codeDetection.js';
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

export function detectLanguage(code: string) {
	return classify(code, rank) ?? null;
}

export function highlightCode(code: string, language: string | null, light: boolean) {
	const explicit = language && resolve(language);
	const detected = explicit ? null : detectLanguage(code);
	const id = explicit ? explicit.id : detected && resolve(detected.id)?.id;
	if (!id || id === 'plaintext') return { markup: escapeMarkup(code), language: null };
	const { markup } = highlightKnown(code, id, light);
	return { markup, language: detected };
}
