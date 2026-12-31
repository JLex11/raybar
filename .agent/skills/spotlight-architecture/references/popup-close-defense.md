# Popup Close Defense

The multi-layer close defense lives in `lib/popup/behavior/defense.js` as `installCloseDefense()` and `uninstallCloseDefense()`. It installs on each popup open and uninstalls on each close.

Different result types behave differently: app launches create windows and shift focus, web search opens an external browser, calculator results copy to clipboard without creating windows, and some results open popup menus. No single signal covers every case.

## Layer 1: Mouse Click Capture

A `button-press-event` handler connected to the search results widget catches mouse clicks on any result. It defers closing with `GLib.idle_add` so the activation handler runs first. Disconnected in `_doClose` via `disconnectObject`.

## Layer 2: Keyboard Activation Capture

In the popup's `captured-event` handler, Enter and Space are captured when focus lands on a result button rather than the entry or a popup menu. This covers keyboard activation of actions such as copy-to-clipboard buttons that do not create windows.

## Layer 3: External Window Focus Tracking

A `global.display` `notify::focus-window` handler detects external application focus at the window manager level, closing the popup whenever `focus_window` becomes non-null. This catches web searches, browser tabs, and app launches. Connect in `_doOpen`, guard with `this._visible`, and disconnect in `_doClose`.

## Additional Safeguards

- `activateDefault` and `activate` are both overridden on `_searchResults` to close the popup before running the original activation.
- `window-created` on `global.display` and `app-state-changed` on `Shell.AppSystem` provide backup triggers.
- `notify::key-focus` closes when focus leaves the widget tree, except for popup menus.
- Backdrop `button-release-event` catches clicks outside the popup.
- `Esc` in `captured-event` and the toggle shortcut (`Ctrl+Space` by default) close the popup.
