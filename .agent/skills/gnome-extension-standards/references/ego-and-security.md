# EGO Review and Security Boundaries

## EGO Hard Rejections

- Module-scope instances, signals, or main-loop sources (only static data structures at file scope).
- Process isolation violations (`Gtk`/`Gdk`/`Adw` in Shell; `St`/`Clutter`/`Meta`/`Shell` in prefs).
- Deprecated imports (`imports.gi.*`, `imports.misc.*`).
- Incomplete cleanup (objects, signals, chrome widgets, or prototype overrides left behind in `disable()`).
- CSS `//` line comments.
- Underscore-prefixed JS-only properties passed to GObject constructors.
- Missing license compatibility or trademark/copyright issues in code or assets.
- Defensive null checks that mask bugs on guaranteed paths, or `try/catch` around standard API calls.
- Invalid metadata (`uuid` format, unsupported `shell-version`, `version-name` over 16 characters).

## Security Boundaries

- **No dynamic code execution**: never pass untrusted input to `eval()` or `Function()`. Parse structured input explicitly or dispatch through allowlists.
- **No shell command injection**: prefer direct library APIs. When spawning a subprocess is required, pass arguments as an array, never a concatenated shell command string.
- **Path validation**: canonicalize user-supplied paths and verify they remain inside the expected prefix before reading or writing.
- **Sensitive data**: never log passwords, API keys, tokens, or personal data, and never store secrets in GSettings or plain state files. Use the system keyring if persistent credentials are required.
- **Extension isolation**: do not expose extension internals on global objects that other code can tamper with, and validate external objects received from other services before use.
- **GSettings safety**: keep schema paths hardcoded and validate or allowlist values before writing them.
