# Lifecycle, Signals, and Actor Safety

## Enable and Disable Symmetry

- Keep `enable()` and `disable()` adjacent in `extension.js`.
- Construct in dependency order: settings first, then managers, then UI widgets.
- Destroy in reverse order: UI first, then managers, then settings.
- Assign `this._settings` before calling any method that might read it.
- Set every object assigned to `this` in `enable()` back to `null` in `disable()`.
- Do not call `run_dispose()` unless strictly required; `destroy()` is sufficient for St widgets.
- Async initializers and `GLib.idle_add` sources must have matching teardown that cancels pending work. Use `GLib.SOURCE_REMOVE` for one-shot idle callbacks.

## Signals

- Prefer `connectObject(..., this)` on objects that support it (including `global.display` and `global.stage` in GNOME Shell 45+), then clean up with `disconnectObject(this)`.
- Use plain `connect` with stored handler IDs only for signals that must persist across open/close cycles (for example, stage capture while enabled) and disconnect each ID explicitly.
- **Never mix lifetimes on the same `(GObject, owner)` pair**: `disconnectObject(owner)` removes every handler registered for that owner on that object. Use plain `connect` with explicit IDs for one lifetime, or use separate owner objects.
- Short-lived widgets may use plain `connect` because GObject disconnects them on finalize.
- **Scope safety in cleanup functions**: never rely on module imports or outer closure variables that may be unavailable when cleanup runs from another scope. Store needed references on the owner object or pass them explicitly.

## Idempotency and Actor Safety

- A repeated `enable()` or `disable()` should converge on the same state. Check before stealing widgets, overriding prototypes, or connecting signals.
- Validate required inputs (types, numeric ranges, allowlisted values) before passing them to APIs.
- Check required objects before first use; stop setup on hard failures and warn cleanly on intentional optional fallbacks.
- Guard optional Overview hierarchy paths with explicit checks rather than masking guaranteed paths with optional chaining.
- Verify `monitorIndex` is in range before creating a `BackgroundManager` for that monitor, and guard `get_preferred_height()` return values with `Number.isFinite()`.
- Use `console.debug`, `console.info`, `console.warn`, or `console.error` instead of bare `log`. Never log sensitive data.
