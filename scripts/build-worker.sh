#!/usr/bin/env bash
set -euo pipefail

output="${1:?Expected an output worker directory}"
mkdir -p "$output"
output="$(realpath "$output")"
cd "$(dirname "${BASH_SOURCE[0]}")/../clipboard"

bun build --target=browser --format=esm --entry-naming '[name].[ext]' --outdir="$output" \
    --external './emojiData.*' --external './kaomojiData.*' \
    worker/highlight.ts worker/highlightLanguages.ts worker/search.ts src/lib/common/codeDetection.ts \
    worker/emoji.ts worker/emojiData.ts worker/kaomojiData.ts

shopt -s nullglob
for source in worker/*.js; do
    cp "$source" "$output/"
done
cp node_modules/highlight.js/LICENSE "$output/highlight.js.LICENSE"
cp worker/emojibase-data.LICENSE worker/unicode.LICENSE "$output/"
cp NOTICE "$output/NOTICE"

case "${TEST_HIGHLIGHTER:-highlight}" in
    highlight) ;;
    prism|prism-direct)
        bun worker/prism/build.ts "$output"
        cp node_modules/prismjs/LICENSE "$output/prism.LICENSE"
        mv "$output/highlight.js" "$output/classic.js"
        direct=false
        if [[ "$TEST_HIGHLIGHTER" == prism-direct ]]; then direct=true; fi
        bun build --target=browser --format=esm --define "PRISM_DIRECT=$direct" --outfile="$output/highlight.js" \
            --external './prism.*' --external './classic.*' worker/prism/preview.ts
        ;;
    *) echo "Unknown test highlighter" >&2; exit 1 ;;
esac
