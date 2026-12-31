---
name: gnome-extension-standards
description: >-
  Defines GNOME Shell 45-51 GJS extension standards covering ESM imports,
  process isolation, enable/disable lifecycle, signal cleanup, GSettings,
  preferences, St CSS, metadata, EGO review rules, and security boundaries.
  Use when writing or reviewing Shell, prefs, schema, stylesheet, or metadata code.
---

# GNOME Extension Standards

Follow these baseline rules across all extension code:

| Area | Rule |
| --- | --- |
| Structure | Place uncompiled modules under `lib/` organized by concern; keep `extension.js` as wiring only. |
| ESM imports | Use `import Name from 'gi://Gio'` and `resource://` URIs. Never use legacy `imports.gi.*` or `imports.misc.*`. |
| Extension base | Shell imports `Extension` from `resource:///org/gnome/shell/extensions/extension.js`; prefs imports `ExtensionPreferences` from `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js`. |
| Process isolation | Shell never imports `Gtk`, `Gdk`, or `Adw`. Prefs never imports `St`, `Clutter`, `Meta`, or `Shell`. |
| GObject constructors | Never pass `_`-prefixed JS-only properties inside `new St.Widget({...})`; assign them after construction. |
| Error handling | Use `try/catch` only for file I/O, JSON parsing, regex, and genuinely external data — never around standard GNOME API calls. |
| Optional chaining | Only for genuinely nullable objects, never for guaranteed methods or properties. |
| CSS comments | Use `/* */` block comments only, never `//` line comments. |

## References

Read only the reference relevant to the code being changed:

- [Lifecycle, signals, and actor safety](./references/lifecycle-and-signals.md) — `enable()`/`disable()` symmetry, `connectObject` vs plain `connect`, scope safety, idempotency, and logging.
- [Preferences and GSettings](./references/prefs-and-gsettings.md) — `ExtensionPreferences`, widget binding, canonical accelerators, schema conventions, and `color-scheme` tracking.
- [St styling and metadata](./references/styling-and-metadata.md) — `stylesheet.css` rules, `-st-icon-style`, glass transparency, and `metadata.json` contract.
- [EGO review and security boundaries](./references/ego-and-security.md) — hard rejections, module-scope state ban, input/path/subprocess safety, and GSettings boundaries.
- [Clutter and St performance](./references/clutter-performance.md) — main-loop discipline, avoiding layout/restyle churn, stage ownership, and event hygiene.
