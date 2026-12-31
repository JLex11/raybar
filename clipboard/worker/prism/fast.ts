// SPDX-License-Identifier: GPL-3.0-or-later
import { inspectSample } from '../../src/lib/common/codeDetection.js';
import { availableLanguages } from '../highlightLanguages.js';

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

export function fastCandidate(code: string): {language: string; score: number}[] | undefined {
	const sample = code.slice(0, 10000).trim().replace(/\s{16,}/g, gap => gap.includes('\n') ? '\n' : ' ');
	if (!sample) return [];
	if (/^[\p{L} ,.!?]+$/u.test(sample) &&
		!/^(?:sudo|git|npm|pnpm|yarn|apt|dnf|import|from|select|delete|create|alter|insert|use|imports|dim|end|go|package|pub|data|sealed|guard|namespace|public|private|typedef)\s/i.test(sample))
		return [];
	if (/^(?:const|let|var)\s+[\w$]+\s*=\s*(?:\d+|true|false|null|['"][^'"\n]*['"])\s*;?$/.test(sample))
		return [{language: 'javascript', score: 5}];
	if (/^select\s+[^;\n]+\s+from\s+[\w."`]+(?:\s+[^;\n]+)?;$/i.test(sample))
		return [{language: 'sql', score: 6}];
	if (/^def\s+\w+\((?:\w+(?:\s*,\s*\w+)*)?\):\s*\n[ \t]+return\s+(?:\w+|'[\w ]*'|"[\w ]*")\s*$/.test(sample))
		return [{language: 'python', score: 7}];
	return undefined;
}

export function fastProbe(code: string) {
	return inspectSample(code, resolve, sample => {
		const choices = fastCandidate(sample);
		if (!choices) return undefined;
		return choices.length ? resolve(choices[0]!.language) : null;
	});
}

export async function probeCode(code: string) {
	const result = fastProbe(code);
	return result === undefined ? (await import('./scorer.js')).classify(code) : result;
}
