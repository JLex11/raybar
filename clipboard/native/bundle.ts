import { EMOJI_DATA } from '../worker/emojiData';
import { KAOMOJI_DATA } from '../worker/kaomojiData';
import { availableLanguages } from '../worker/highlightLanguages';

const out = process.argv[2];
for (const [name, data] of Object.entries({ emoji: EMOJI_DATA, kaomoji: KAOMOJI_DATA, languages: availableLanguages })) {
	await Bun.write(`${out}/${name}.json`, JSON.stringify(data));
}

const result = await Bun.build({
	entrypoints: ['./search.ts', './highlight.ts'],
	outdir: out,
	target: 'browser',
	format: 'iife',
	minify: true,
});
if (!result.success) throw new AggregateError(result.logs);
