# Manual Wayland Test Checklist

Test on at least one supported GNOME Shell version (45 through 51, preferably 50 or 51) under Wayland:

- [ ] Extension enables without errors in the journal.
- [ ] `Ctrl+Space` opens the popup positioned correctly on the target monitor.
- [ ] Typing shows results from apps and system actions.
- [ ] `Enter` activates a result and closes the popup.
- [ ] `Esc` closes the popup.
- [ ] Clicking outside closes the popup.
- [ ] Opening a web search result closes the popup and focuses the browser.
- [ ] `Ctrl+Space` toggles closed when the popup is open.
- [ ] Preferences window opens and all preferences pages work (General, Appearance, Shortcut, About).
- [ ] Changing the shortcut in preferences updates the live binding.
- [ ] Dark, Light, and Default theme modes all work.
- [ ] Live theme switching works when set to Default.
- [ ] Disabling the extension cleanly returns search widgets to the Overview.
- [ ] Enable -> Disable -> Enable cycle works without restarting the shell.
- [ ] Opening Spotlight inside Overview and typing does not produce a black screen.
