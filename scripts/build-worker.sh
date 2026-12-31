#!/usr/bin/env bash
set -euo pipefail

output="${1:?Expected an output worker directory}"
mkdir -p "$output"
output="$(realpath "$output")"
cd "$(dirname "${BASH_SOURCE[0]}")/../clipboard"

bun build --target=browser --format=esm --outdir="$output" \
    --external './emojiData.*' --external './kaomojiData.*' \
    worker/highlight.ts worker/highlightLanguages.ts worker/search.ts \
    worker/emoji.ts worker/emojiData.ts worker/kaomojiData.ts

shopt -s nullglob
for source in worker/*.js; do
    cp "$source" "$output/"
done
cp node_modules/highlight.js/LICENSE "$output/highlight.js.LICENSE"
cp worker/emojibase-data.LICENSE worker/unicode.LICENSE "$output/"
cp NOTICE "$output/NOTICE"
