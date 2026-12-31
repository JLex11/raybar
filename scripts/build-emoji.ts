import { EMOJI_DATA } from '../clipboard/worker/emojiData';
import { KAOMOJI_DATA } from '../clipboard/worker/kaomojiData';

const output = process.argv[2];
for (const [name, data] of [['emojiData', EMOJI_DATA], ['kaomojiData', KAOMOJI_DATA]] as const) {
    const rows = data.map(tuple => JSON.stringify(tuple));
    await Bun.write(`${output}/${name}.json`, `[\n${rows.join(',\n')}\n]\n`);
}
