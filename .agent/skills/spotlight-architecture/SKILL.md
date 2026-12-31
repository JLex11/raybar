---
name: spotlight-architecture
description: >-
  Documents Spotlight's popup positioning, animations, overview search borrowing,
  workspace thumbnail enhancements, close defense, and GNOME 51 porting notes.
  Use when modifying popup layout, animations, key events, overview integration,
  or GNOME Shell version compatibility.
---

# Spotlight Architecture

Keep popup behavior predictable across GNOME Shell 45 through 51 on Wayland.

## Core Invariants

- **Positioning and sizing** (`lib/popup/components/positioner.js`): Size and position the popup once per open, deferred via `GLib.idle_add` so CSS layout settles before `get_preferred_height` runs. Do not reposition as results arrive. Place the vertical center at 25% of monitor height from the top (minimum 20 px top margin). Read width from GSettings `popup-width` (default 640 px), capped at 85% of monitor width.
- **Animations**: Use `actor.ease()` with `Clutter.AnimationMode.EASE_OUT_QUAD`. Open animates opacity `0` to `255` and scale `0.96` to `1.0` over 180 ms. Close animates opacity `255` to `0` over 150 ms. Check `St.Settings.get().enable_animations` first and skip easing when disabled. Cancel in-flight transitions with `actor.remove_transition(name)` before starting new ones.
- **Layout managers**: `St.BinLayout` is not available as a constructor from `gi://St`; use `new Clutter.BinLayout()` from `gi://Clutter`. `St.BoxLayout` and `St.Table` are available directly from `St`.
- **Key events**: Match `notify::keyval` with `Clutter.KEY_*` symbols rather than hardware keycodes.
- **Icons and style checks**: Use symbolic icons through `St.Icon` with `icon_name`, never Unicode characters. Use `has_style_class_name()` instead of `style_class.includes()` to avoid partial class-name matches.

## References

Read only the reference relevant to the task:

- [Overview search and thumbnails](./references/overview-search.md) — borrowing and restoring Overview search widgets, type-to-search interception, thumbnail scaling, and wallpaper backgrounds.
- [Popup close defense](./references/popup-close-defense.md) — three-layer close defense for mouse, keyboard, and external window activation.
- [GNOME 51 porting notes](./references/gnome-51-porting.md) — `SearchEntry`, Clutter event controllers, removed APIs, and `PopupMenu` changes.
- [Clipboard worker and build pipeline](./references/clipboard-worker.md) — TypeScript/Bun worker build, GJS subprocess/IPC safety, and test commands.
