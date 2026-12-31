// SPDX-License-Identifier: GPL-3.0-or-later
import { inspectSample } from '../../src/lib/common/codeDetection.js';
import { resolve } from './fast.js';
import { candidates } from './detect.js';
export { resolve } from './fast.js';

export type Candidate = ReturnType<typeof candidates>[number];
type Rank = (sample: string, choices: Candidate[]) => string | null;

export function classify(code: string, rank?: Rank) {
	return inspectSample(code, resolve, sample => {
		const choices = candidates(sample);
		const best = choices[0];
		if (!best || best.score < 3) return null;
		if (best.score >= 5 && best.score > (choices[1]?.score ?? 0))
			return resolve(best.language);
		if (!rank) return undefined;
		const id = rank(sample, choices);
		return id ? resolve(id) : null;
	});
}
