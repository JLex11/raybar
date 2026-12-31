// SPDX-License-Identifier: GPL-3.0-or-later
import { inspectSample } from '../../src/lib/common/codeDetection.js';
import { availableLanguages } from '../highlightLanguages.js';
import { candidates } from './detect.js';

// Stored language IDs include aliases from earlier clipboard entries.
const ids = new Map<string, string>();
for (const {id} of availableLanguages) ids.set(id, id);
for (const [id, names] of Object.entries({
	xml: 'html xhtml rss atom xjb xsd xsl plist wsf svg', bash: 'sh zsh', c: 'h',
	cpp: 'cc c++ h++ hpp hh hxx cxx', csharp: 'cs c#', markdown: 'md mkdown mkd',
	diff: 'patch', ruby: 'rb gemspec podspec thor irb', go: 'golang', graphql: 'gql',
	ini: 'toml', java: 'jsp', javascript: 'js jsx mjs cjs', json: 'jsonc json5',
	kotlin: 'kt kts ktm ktx', lua: 'pluto', makefile: 'mk mak make', perl: 'pl pm',
	objectivec: 'mm objc obj-c obj-c++ objective-c++', plaintext: 'text txt',
	python: 'py gyp ipython', 'python-repl': 'pycon', rust: 'rs', shell: 'console shellsession',
	yaml: 'yml', typescript: 'ts tsx mts cts', vbnet: 'vb',
})) {
	for (const name of names.split(' ')) ids.set(name, id);
}

export function resolve(id: string) {
	const canonical = ids.get(id.toLowerCase());
	return availableLanguages.find(lang => lang.id === canonical);
}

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

export function probeCode(code: string) {
	return classify(code);
}
