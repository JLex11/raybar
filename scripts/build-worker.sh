#!/usr/bin/env bash
set -euo pipefail

output="${1:?Expected an output worker directory}"
mkdir -p "$output"
output="$(realpath "$output")"
cd "$(dirname "${BASH_SOURCE[0]}")/../clipboard"

entries=(worker/highlight.ts src/lib/common/codeDetection.ts)
rm -f "$output"/{classic.js,prism.js,prism-extra.js,scorer.js,prism.LICENSE,highlight.js.LICENSE}
if [[ "${TEST_HIGHLIGHTER:-highlight}" == prism-standalone ]]; then
    entries=()
else
    cp node_modules/highlight.js/LICENSE "$output/highlight.js.LICENSE"
fi
bun build --target=browser --format=esm --entry-naming '[name].[ext]' --outdir="$output" \
    --external './emojiData.*' --external './kaomojiData.*' \
    "${entries[@]}" worker/highlightLanguages.ts worker/search.ts \
    worker/emoji.ts worker/emojiData.ts worker/kaomojiData.ts

shopt -s nullglob
for source in worker/*.js; do
    cp "$source" "$output/"
done
cp worker/emojibase-data.LICENSE worker/unicode.LICENSE "$output/"
cp NOTICE "$output/NOTICE"

case "${TEST_HIGHLIGHTER:-highlight}" in
    highlight) ;;
    prism|prism-direct|prism-standalone)
        bun worker/prism/build.ts "$output"
        cp node_modules/prismjs/LICENSE "$output/prism.LICENSE"
        direct=true
        entry=hybrid
        if [[ "$TEST_HIGHLIGHTER" == prism-standalone ]]; then
            entry=standalone
            bun build --target=browser --format=esm --external './scorer.*' --outfile="$output/codeDetection.js" worker/prism/fast.ts
            bun build --target=browser --format=esm --external './scorer.*' --outfile="$output/scorer.js" worker/prism/probe.ts
        else
            mv "$output/highlight.js" "$output/classic.js"
            if [[ "$TEST_HIGHLIGHTER" == prism ]]; then direct=false; fi
        fi
        bun build --target=browser --format=esm --define "PRISM_DIRECT=$direct" --outfile="$output/highlight.js" \
            --external './prism.*' --external './prism-extra.*' --external './classic.*' \
            --external './codeDetection.*' --external './scorer.*' "worker/prism/$entry.ts"
        ;;
    *) echo "Unknown test highlighter" >&2; exit 1 ;;
esac
