---
name: gnome-extension-release
description: >-
  Covers versioning, building, local installation, packaging, and EGO release
  checks for Spotlight. Use when preparing a release, bumping version-name,
  syncing the local install, or packaging an extension archive.
---

# GNOME Extension Release

## Versioning

- Update `version-name` in `metadata.json` using `YYYY.PATCH` (max 16 characters, reset patch to `01` each calendar year).
- Confirm `shell-version` includes only supported releases (`"45"` through `"51"`).
- Confirm `uuid`, `settings-schema`, and `gettext-domain` match `schemas/*.gschema.xml` and compiled locale catalogs.

## Pre-Release Build and Validation

Run the local build and install script:

```bash
bash scripts/install.sh
```

This runs `scripts/test.mjs`, builds `clipboard/` via `scripts/build-clipboard.sh`, executes `scripts/test-worker.mjs` and `scripts/test-storage.mjs`, checks JS syntax with `node --check`, validates schemas with `glib-compile-schemas --strict --dry-run`, checks CSS brace balance, and syncs the runtime files to `~/.local/share/gnome-shell/extensions/spotlight@nin`.

When import or OCR behavior changed, also run:

```bash
TEST_WORKER="$build_dir/worker/spotlight-worker.aot" python3 scripts/test-import.py
```

## Archive Hygiene for EGO

Include only runtime files in the release archive:

- `extension.js`, `prefs.js`, `metadata.json`, `stylesheet.css`
- `lib/`, `prefs/`, `icons/`, `schemas/*.gschema.xml`
- Built runtime assets (`worker/`, `clipboard/`, `locale/`)

Exclude `schemas/gschemas.compiled`, `.git/`, `.agent/`, `.claude/`, `.github/`, `scripts/`, `node_modules/`, and test fixtures.

## Final Verification

- Test a clean install from the packaged archive on a supported GNOME Shell Wayland session (or nested Wayland).
- Watch `journalctl -f /usr/bin/gnome-shell | grep -i spotlight` for errors during enable, search, popup close, and disable.
- Verify an Enable -> Disable -> Enable cycle without restarting the shell.
