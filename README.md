<h1 align="center">Raybar</h1>

<p align="center">
  <strong>A compact, keyboard-driven launcher for GNOME Shell 45 through 51 on Wayland.</strong>
</p>

<p align="center">
  <a href="https://github.com/JLex11/raybar">Repository</a>
</p>

<p align="center">
  <strong>Version:</strong> 1.0.0
  &nbsp;•&nbsp;
  <strong>Shortcut:</strong> <code>Ctrl + Space</code>
</p>

## Installation

### From source

```bash
git clone https://github.com/JLex11/raybar.git
cd raybar
bash scripts/install.sh
# Log out and back in on Wayland before enabling.
gnome-extensions enable raybar@jlex11
```

### curl

```bash
curl -sL https://raw.githubusercontent.com/JLex11/raybar/main/scripts/install.sh | sh
# Log out and back in on Wayland before enabling.
gnome-extensions enable raybar@jlex11
```

## Features

- **Unified search**: Combines GNOME Shell search providers, applications, files, and built-in actions in a single list ranked by frequency and recency.
- **Home view and history**: Displays quick modes and recent searches when the query is empty, with `↑` / `↓` recall.
- **Quick keys and actions**: Launches visible results with `Alt + 1` through `Alt + 9`, shows contextual hints in the bottom action bar, and opens the action panel with `Ctrl + K`.
- **Inline calculator**: Evaluates expressions with the `=` prefix or automatic math detection.
- **Window switcher**: Lists open windows with `.` and groups them by monitor when multiple displays are connected.
- **System and window commands**: Provides lock, suspend, theme toggle, Do Not Disturb, Night Light, screenshot, empty trash, and window tiling commands under `>`.
- **Project launcher**: Scans a configurable projects folder with `p ` and opens repositories in your preferred editor.
- **Web search shortcuts**: Launches queries directly using `g `, `yt `, `gh `, `ddg `, and `w `.
- **Inline AI assistant**: Runs queries with `?` through local CLI providers (`agy`, `opencode`, `codex`) with model selection and persisted chat history.
- **Optional clipboard history and emoji picker**: Stores copied text, code, links, files, and images locally using SQLite or JSON storage, with syntax highlighting, image and link previews, incognito mode, retention settings, and import from a previous clipboard profile.
- **Configurable appearance**: Supports Follow system, Dark, and Light themes, Neutral or Blue selection accents, adjustable width, vertical position, corner radius, native rounded blur, or an external popup blur provider.

## Usage

| Action | Input |
| --- | --- |
| Open or close Raybar | `Ctrl + Space` |
| Search apps, files, and providers | Type query, `Enter` |
| Launch visible result | `Alt + 1` through `Alt + 9` |
| Open action panel | `Ctrl + K` |
| Recall recent searches | `↑` / `↓` when empty |
| Evaluate math expression | `= 2 + 2` or type math |
| Switch open windows | `.` |
| Run system or window commands | `>` |
| Open a project | `p <name>` |
| Search the web | `g `, `yt `, `gh `, `ddg `, or `w <query>` |
| Ask the AI assistant | `? <prompt>` |
| Dismiss | `Esc`, `Ctrl + Space`, or click outside |

## Preferences

```bash
gnome-extensions prefs raybar@jlex11
```

Preferences are organized into four pages:

- **General**: Target monitor, empty-state layout, clipboard history toggle, unified results, search history, calculator, window switcher, project launcher, and AI assistant settings.
- **Appearance**: Theme, selection accent, popup width, vertical position, corner radius, background blur effect and opacity, compact category column, and action bar visibility.
- **Shortcuts**: Global toggle shortcut and Quick Keys toggle.
- **Advanced**: Clipboard profile import, clipboard preferences, and version details.

## Architecture

Raybar borrows the GNOME Overview search entry and search controller widgets while the popup is open and returns them when the popup closes. This lets Raybar reuse every search provider registered with GNOME Shell while keeping the Overview functional.

Optional clipboard processing, syntax highlighting, and SQLite access run inside an isolated worker subprocess so heavy work stays off the Shell main thread.

## Contributing

Contributions of all types are welcome. Before opening a pull request, read the [contributor guide](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md) for architecture, code style, and verification rules.

## Code of Conduct

This project follows the [Contributor Covenant](./CODE_OF_CONDUCT.md).

## Security

Do not open a public issue for security vulnerabilities. See the [security policy](./SECURITY.md) for private reporting through GitHub Security Advisories.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
