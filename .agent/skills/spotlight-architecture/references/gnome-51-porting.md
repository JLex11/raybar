# GNOME 51 Porting Notes

Keep these API differences in mind when touching Overview integration, effects, cursors, or menus:

- **`SearchEntry`**: `ControlsManager` in `ui/overviewControls.js` introduces `SearchEntry` from `ui/search.js` in place of `St.Entry`. It extends `St.Entry` and adds `activate-new-instance` on `Ctrl+Enter`. Standard `St.Entry` methods remain compatible when borrowing `Main.overview.searchEntry`.
- **Event controllers**: Direct event signal connections on actors still work but are deprecated in favor of Clutter event controllers (`Clutter.KeyController`, `Clutter.ClickGesture`, and similar).
- **Shaders**: `Shell.GLSLEffect` was removed; use `Clutter.ShaderEffect`.
- **Backend lookup**: `Clutter.get_default_backend()` was removed; use `global.stage.context.get_backend()` or `actor.get_context().get_backend()`.
- **Cursor tracking**: `ui/pointerWatcher.js` was removed; use `global.backend.get_cursor_tracker()`.
- **Popup menus**: `PopupMenu.open()` and `close()` take an options object such as `{animate: false}` instead of a bare boolean argument.
