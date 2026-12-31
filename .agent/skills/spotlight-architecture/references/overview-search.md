# Overview Search and Thumbnails

## Overview Search Borrowing

`OverviewSearchStealer` in `lib/overview/searchStealer.js` borrows GNOME Overview search widgets only while the Spotlight popup is open. Keeping them attached to the Overview when closed avoids allocating detached actors inside GNOME Shell 51's overview layout.

### Lifecycle

1. **`steal()` (on enable)**: Records references to `Main.overview.searchEntry`, `Main.overview.searchController`, their parents, and `_search._searchResults` without detaching them. Backs up and installs guarded overrides on:
   - `Main.overview.toggle` so pressing Super while Spotlight is open closes Spotlight instead of leaving it orphaned.
   - `_searchResults.activateDefault` and `_searchResults.activate` so Spotlight records history and closes before running the original activation (covering both Enter on the default result and Tab-selected providers).
   - `_search._searchCancelled` so the controller does not cancel itself while Spotlight is open.
   - `_search.reset` so `vfunc_unmap()` does not wipe entry text or drop key focus while Spotlight hides GNOME's search controller behind a custom view.
   - `_search._setSearchActive` so GNOME's search controller stays inactive while a Spotlight custom view owns the query.
2. **`attachToPopup(entryContainer, resultsContainer)` (on open)**: Connects a stage `captured-event` handler only while open (avoiding C-to-JS overhead on every desktop event when closed) to forward printable keys to the entry while the Overview is visible. Adds `spotlight-entry-stolen` and temporary transparent inline styles so the Overview background does not flash before St restyles, then reparents the entry and search controller into the popup.
3. **`returnToOverview()` (on close)**: Disconnects the stage `captured-event` handler, clears the stolen style class and inline style, clears search text, hides the search controller, and returns both widgets to their recorded original parents.
4. **`restore()` (on disable)**: Calls `returnToOverview()`, restores every backed-up method on `Main.overview`, `_search`, and `_searchResults`, and clears all references.

### Key Rules

- Return widgets to the Overview on popup close, not only on extension disable.
- Back up every overridden method before replacing it and restore it in `restore()`.
- Verify that every called method exists on the target object before invoking or wrapping it.

## Type-to-Search Interception

GNOME's Overview activates search on printable key presses at the stage level. Because the Overview handler connects earlier in the capture chain, returning `Clutter.EVENT_STOP` from an extension handler does not prevent the Overview handler from running first. Forward printable keys (`unicode >= 0x20`) directly to `this._entry.event(event)` while the popup is open, then return `Clutter.EVENT_STOP`.

## Workspace Thumbnails

`ThumbnailEnhancer` in `lib/overview/thumbnails.js` runs once on enable and reverts on disable:

- **Scale**: Sets `_thumbnailsBox._maxThumbnailScale` to `0.1` (roughly doubling the default scale) and overrides `SecondaryMonitorDisplay.prototype._getThumbnailsHeight` with the same scale factor.
- **Wallpaper background**: Overrides `WorkspaceThumbnail.prototype._init` to attach a `BackgroundManager` inside `_contents` with vignette disabled, and overrides `_onDestroy` to clean up the manager and signals. Connect to `loaded` and `changed` to call `queue_relayout()` on the background actor so thumbnails do not stay blank on Shell 50.
- **Multi-monitor safety**: Validate that `_contents` exists before creating a `BackgroundManager`. Clamp `monitorIndex` to valid indices of `Main.layoutManager.monitors`. In `_getThumbnailsHeight`, fall back to `_maxThumbnailScale` if the public getter is unavailable, and guard return values with `Number.isFinite()` because `NaN` breaks the overview layout.
