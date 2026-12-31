# Clutter and St Performance

In GNOME Shell, extension code runs on the compositor main thread. Unnecessary layout passes, restyles, or event crossings stall the entire desktop.

## Main-Loop Discipline

- Avoid synchronous file I/O, subprocess waits, or large loops while opening, closing, or typing in the popup.
- Batch nested state updates instead of triggering repeated redraws or list rebuilds per item.

## Layout and Restyling

- Do not restyle hidden row controls or rebuild stale previews on mode switches; prepare controls on demand when a row or view becomes active.
- Defer non-critical work (batch badges, secondary pickers, off-screen layout prep) with `GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, ...)` and return `GLib.SOURCE_REMOVE`.
- Track every pending idle/timeout source ID and remove it in close/destroy paths so callbacks never run against torn-down actors.

## Stage Ownership Through Shutdown

- Keep closed reusable rows and containers explicitly owned by their stage parent or destroyed cleanly in teardown so Shell shutdown never hits orphaned or double-destroyed Clutter actors.
- Verify parent membership (`actor.get_parent()`) before reparenting or removing children.

## C-to-JS Event Hygiene

- Connect high-frequency stage handlers (`captured-event`, pointer, or scroll listeners) only while the popup is open and disconnect them on close.
- Guard handlers with cheap early returns (`if (!this._visible) return Clutter.EVENT_PROPAGATE;`) before reading event details or calling into JS logic.
