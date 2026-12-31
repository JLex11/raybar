# Clipboard Worker and Build Pipeline

## Build Pipeline

`scripts/build-clipboard.sh <output_dir>` compiles the `clipboard/` subsystem into a standalone output directory:

- Compiles TypeScript (`tsc`) into `<output_dir>/clipboard/`, copying `NOTICE` and `saveImage.js`.
- Builds the isolated AOT worker (`spotlight-worker.aot`) from `clipboard/worker/worker.ts` using Bun and copies `highlight.js.LICENSE`.
- Compiles Sass themes into `theme.gresource` while stripping any top-level `stage { ... }` blocks so clipboard themes never restyle the Shell stage.
- Compiles `resources.gresource` and `.po` translation catalogs into `locale/<lang>/LC_MESSAGES/raybar@jlex11.mo`.
- Validates and compiles `schemas/` into `<output_dir>` via `glib-compile-schemas --strict`.

## GJS Subprocess and IPC Rules

- Spawn workers through `Gio.Subprocess` with explicit argument arrays, never concatenated shell strings.
- Pass a `Gio.Cancellable` to every asynchronous stream read/write and wait call.
- On disable or shutdown, cancel active `Gio.Cancellable` instances, close open input/output streams, and terminate any owned worker subprocess cleanly.
- Treat worker stdout/stderr as external data: validate parsed JSON structure and handle malformed responses without leaving UI state stuck.
- Keep OCR and heavy parsing off the Shell main thread inside the isolated worker.

## Verification Commands

```bash
node scripts/test.mjs
build_dir="$(mktemp -d)"
bash scripts/build-clipboard.sh "$build_dir"
node scripts/test-worker.mjs "$build_dir/worker/spotlight-worker.aot"
GIO_USE_VFS=local gjs -m scripts/test-storage.mjs "$build_dir"
TEST_WORKER="$build_dir/worker/spotlight-worker.aot" python3 scripts/test-import.py
```

Clean up `$build_dir` when finished (for example with `trap 'rm -rf "$build_dir"' EXIT`).
