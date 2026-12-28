#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="${HOME}/.local/share/gnome-shell/extensions/spotlight@nin"

cd "$REPO_DIR"

echo "==> Running unit tests"
node scripts/test.mjs

echo "==> Checking JS syntax"
mapfile -t JS_FILES < <(find extension.js prefs.js lib prefs -type f -name '*.js' | sort)
for f in "${JS_FILES[@]}"; do
    node --check "$f"
done
echo "OK: ${#JS_FILES[@]} JS files"

echo "==> Validating GSettings schema"
glib-compile-schemas --strict --dry-run schemas/

echo "==> Checking stylesheet braces"
python3 -c '
s = open("stylesheet.css").read()
o, c = s.count("{"), s.count("}")
assert o == c, f"Unbalanced CSS braces: {o} vs {c}"
print(f"OK: {o}/{c} braces")
'

echo "==> Syncing to ${EXT_DIR}"
mkdir -p "$EXT_DIR" "$EXT_DIR/schemas"
cp extension.js prefs.js stylesheet.css "$EXT_DIR/"
cp -a lib prefs icons "$EXT_DIR/"
cp schemas/*.xml "$EXT_DIR/schemas/"

echo "==> Compiling live GSettings schema"
glib-compile-schemas --strict "$EXT_DIR/schemas/"

echo "==> Done! (Log out and back in on Wayland to reload ES modules.)"
