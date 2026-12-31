---
name: testing-and-linting
description: >-
  Documents automated checks, CI validators, verification scope, and GNOME Shell
  debugging aids (Looking Glass, nested Wayland, journalctl, schema reload).
  Use when verifying code, CSS, schema, or runtime changes, or diagnosing
  Overview search and popup issues.
---

# Testing and Linting

## Automated Checks

Run the smallest checks covering the changed files first:

```bash
# JavaScript syntax check (ES modules)
for f in $(find . -name "*.js" -not -path "./.git/*" -not -path "./.agent/skills/*"); do
    node --check "$f"
done

# Schema compilation
glib-compile-schemas --strict schemas/

# YAML lint
yamllint .github/ -c .yamllint

# Shell script lint
shellcheck scripts/*.sh
```

The GitHub Actions workflow in `.github/workflows/ci.yml` runs these plus metadata validation, process isolation, deprecated import detection, GObject constructor property scanning, CSS comment style, stale reference detection, and skill structure validation.

## Verification Scope

- **Before coding**: Read the implementation and its callers, search for the same bug pattern elsewhere, and state assumptions that affect scope.
- **For GSettings schemas**: Check XML validity, `glib-compile-schemas --strict`, schema resolution, and read-back values before removing a working fallback.
- **For GNOME Shell APIs**: Confirm methods against actual GNOME Shell source or official GIR documentation rather than third-party tutorials.
- **For CSS changes**: Confirm there are no `//` line comments.
- **Before reporting**: Clearly distinguish what was verified right now from unverified assumptions or unavailable tools.

## Debugging Aids

- **Looking Glass**: Press `Alt+F2`, type `lg`, open Extensions, and inspect `Main.extensionManager.lookup('spotlight@nin').stateObj`.
- **Nested Wayland shell**: `dbus-run-session -- gnome-shell --nested --wayland`.
- **Journal logs**: `journalctl -f /usr/bin/gnome-shell | grep -i spotlight` (use `console.debug`, `console.info`, `console.warn`, or `console.error`).
- **Schema reload**: Run `glib-compile-schemas schemas/` after editing schema XML and restart the shell.
- **Overview search diagnostics**: If typing inside Overview causes blanking, inspect `OverviewSearchStealer` in `lib/overview/searchStealer.js` and verify `attachToPopup()` / `returnToOverview()` plus the `_search._reset` and `_setSearchActive` guards. For activation close issues, inspect all three layers in `lib/popup/behavior/defense.js`.

## References

- [Manual Wayland test checklist](./references/manual-test-checklist.md) — runtime checks to run on a live GNOME Shell Wayland session.
- [GNOME Shell and GIR API inspection](./references/api-inspection.md) — inspecting installed Shell JS, GIR signatures, and theme CSS directly.
