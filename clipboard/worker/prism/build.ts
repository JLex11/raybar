// SPDX-License-Identifier: GPL-3.0-or-later
import { availableLanguages } from '../highlightLanguages';
import components from 'prismjs/components.json';

const output = process.argv[2];
const ids: Record<string, string> = {
	xml: 'markup', 'php-template': 'php', 'python-repl': 'python', shell: 'shell-session',
};
const selected = new Set(availableLanguages.map(({ id }) => ids[id] ?? id));
selected.delete('plaintext'); // Included in core.
for (const id of ['regex', 'js-templates', 'jsx', 'tsx']) selected.add(id);

const definitions: string[] = [];
const deferred: string[] = [];
const common = new Set(['javascript', 'markup', 'regex', 'clike', 'css', 'python', 'bash', 'json', 'sql']);
const dependencies: Record<string, string[]> = {};
async function include(id: string) {
	if (Object.hasOwn(dependencies, id)) return;
	const spec = components.languages[id];
	if (!spec) throw new Error(`Unknown Prism component: ${id}`);
	const deps = [...[spec.require].flat().filter(Boolean),
		...[spec.modify, spec.optional].flat().filter(name => selected.has(name))];
	dependencies[id] = [...new Set(deps)];
	for (const dep of dependencies[id]) await include(dep);
	const source = await Bun.file(`node_modules/prismjs/components/prism-${id}.js`).text();
	const group = common.has(id) ? definitions : deferred;
	group.push(`${JSON.stringify(id)}() {\n${source}\n}`);
}
for (const id of selected) await include(id);

// Components expect the same lexical Prism binding. Keep factories static and
// load only packaged grammars, without evaluating source at runtime.
const core = await Bun.file('node_modules/prismjs/components/prism-core.js').text();
await Bun.write(`${output}/prism.js`, `// Prism.js · MIT · see prism.LICENSE
${core}
export { Prism };
export const components = {
${definitions.join(',\n')}
};
export const dependencies = ${JSON.stringify(dependencies, null, 2)};
export const languages = ${JSON.stringify(Object.fromEntries(availableLanguages.map(({id}) => [id, ids[id] ?? id])), null, 2)};
`);
await Bun.write(`${output}/prism-extra.js`, `// Prism.js · MIT · see prism.LICENSE
import { Prism, components } from './prism.js';
Object.assign(components, {
${deferred.join(',\n')}
});
`);
