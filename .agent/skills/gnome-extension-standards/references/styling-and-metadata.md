# St Styling and Metadata

## Stylesheet (`stylesheet.css`)

- `stylesheet.css` at the extension root is auto-loaded by GNOME Shell.
- Use `/* */` block comments only; never use `//` line comments.
- St supports a subset of CSS (`color`, `background`, `border`, `border-radius`, `padding`, `margin`, `font`). Set box-model layout dimensions such as width, height, and min-width from JavaScript (`set_width`, `set_height`).
- Apply classes with `widget.add_style_class_name()` instead of inline style strings (except temporary anti-flash overrides on borrowed actors that are cleared on return).
- Detect dark/light mode through `org.gnome.desktop.interface` `color-scheme`.
- For translucent glass backgrounds without shaders or `ext-background-effect-v1`, keep `rgba` alpha between `0.80` and `0.90` to balance translucency and legibility.
- Set `-st-icon-style: requested` on icon actors so symbolic icons follow their natural style and regular app icons keep full color. Never force `symbolic` globally.

## Metadata (`metadata.json`)

- Required fields: `uuid`, `name`, `description`, `shell-version`, `url`.
- `uuid` uses an email-like format matching the install directory name (`~/.local/share/gnome-shell/extensions/<uuid>/`).
- `shell-version` lists supported versions as strings (`"45"` through `"51"`).
- `settings-schema` is optional and defaults to `org.gnome.shell.extensions.<uuid>`.
- `version-name` is a string up to 16 characters shown on EGO (format: SemVer `MAJOR.MINOR.PATCH`).
- `gettext-domain` is required for translations.
