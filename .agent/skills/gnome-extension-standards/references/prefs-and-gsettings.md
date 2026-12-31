# Preferences and GSettings

## Preferences (`prefs.js` and `prefs/`)

- `prefs.js` exports a default class extending `ExtensionPreferences` with `fillPreferencesWindow(window)` adding `Adw.PreferencesPage` instances.
- Import only `Adw`, `Gtk`, `Gio`, `GLib`, and `GObject` — never `St`, `Clutter`, `Meta`, or `Shell`.
- Bind controls using `settings.bind(key, widget, property, Gio.SettingsBindFlags.DEFAULT)`.
- Use `Adw.ActionRow` with `Gtk.ShortcutLabel` or custom accelerator capture for shortcut rows.
- Always null-check `Gdk.keyval_name()` because it returns `null` for unknown keyvals.
- Build canonical accelerator strings with `Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask)` instead of manual string concatenation, filtering `mask` through `Gtk.accelerator_get_default_mod_mask()` to strip non-accelerator modifiers such as Lock.

## GSettings Schemas

- Place schema XML files under `schemas/` at the extension root, named to match the schema ID (`org.gnome.shell.extensions.<name>`).
- Never commit or ship `gschemas.compiled`; GNOME Shell 44+ compiles schemas on install.
- Common key types: `as` (string array for shortcuts), `b` (boolean), `i` (integer), `s` (string).
- Listen for changes with `connectObject` on `changed::key` or `changed`.
- Track system dark/light preference through `org.gnome.desktop.interface` `color-scheme` (`changed::color-scheme`) for live theme updates.
