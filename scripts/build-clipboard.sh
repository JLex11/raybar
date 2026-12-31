#!/usr/bin/env bash
set -euo pipefail

output="${1:?Expected an output directory}"
mkdir -p "$output"
output="$(realpath "$output")"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
glib-compile-schemas --strict --targetdir="$output" schemas/
cd clipboard
bun install --frozen-lockfile --ignore-scripts
node_modules/.bin/tsc --outDir "$output/clipboard"
cp NOTICE "$output/clipboard/"
cp saveImage.js "$output/clipboard/"
mkdir -p "$output/worker"
for worker in worker ocr; do
    source=worker/worker.ts
    if [[ "$worker" == ocr ]]; then
        source=worker/ocrWorker.ts
    fi
    bun build --compile --aot --no-compile-runtime --no-compile-function-source \
        --outfile="$output/worker/spotlight-$worker.aot" "$source"
done
cp node_modules/highlight.js/LICENSE "$output/worker/highlight.js.LICENSE"

mkdir -p "$output/css"
export PATH="$PWD/node_modules/.bin:$PATH"
for theme in default yaru; do
    for variant in light dark high-contrast; do
        css="$output/css/stylesheet-$theme-$variant.css"
        sass --no-source-map --quiet --load-path=resources/css/themes/default \
            --load-path="resources/css/themes/$theme/gnome-shell-sass" \
            "resources/css/themes/$theme/$variant.scss" "$css"
        # Never let a clipboard theme restyle the whole stage.
        sed -i '/^stage {/,/^}/d' "$css"
    done
done
for variant in light dark; do
    VARIANT="$variant" postcss resources/css/template.scss --config template |
        sass --no-source-map --quiet --stdin "$output/css/template-$variant.css"
done
glib-compile-resources --target="$output/clipboard/theme.gresource" --sourcedir="$output" resources/theme.gresource.xml
glib-compile-resources --target="$output/clipboard/resources.gresource" --sourcedir=resources resources/resources.gresource.xml
for po in resources/po/*.po; do
    locale="${po##*/}"
    messages="$output/locale/${locale%.po}/LC_MESSAGES"
    mkdir -p "$messages"
    msgfmt "$po" -o "$messages/spotlight@nin.mo"
done
