# GNOME Shell and GIR API Inspection

Verify Shell methods, properties, and signals against the installed binaries instead of relying on memory or third-party guides.

## GNOME Shell JS Source

Locate `libgnome-shell.so` depending on the distribution:

- Arch: `/usr/lib/gnome-shell/libgnome-shell.so`
- Fedora: `/usr/lib64/gnome-shell/libgnome-shell.so`
- Debian/Ubuntu: `/usr/lib/x86_64-linux-gnu/gnome-shell/libgnome-shell.so`

List embedded modules and extract specific files with `gresource`:

```bash
SO=/usr/lib/gnome-shell/libgnome-shell.so
gresource list "$SO" | grep -i search
gresource extract "$SO" /org/gnome/shell/ui/overviewControls.js | less
```

## GIR API Definitions

Query installed `.gir` files to confirm exact method signatures, constructor properties, and signal names:

- Mutter/Clutter: `/usr/lib*/mutter-*/Clutter-*.gir` and `Meta-*.gir`
- Shell/St: `/usr/lib*/gnome-shell/St-*.gir` and `Shell-*.gir`
- GTK/Adwaita (for prefs): `/usr/share/gir-1.0/Gtk-4.0.gir` and `Adw-1.gir`

```bash
rg -n 'name="(remove_transition|grab_accelerator)"' /usr/lib*/mutter-*/Clutter-*.gir /usr/lib*/mutter-*/Meta-*.gir
rg -n 'class name="Entry"' -A 25 /usr/lib*/gnome-shell/St-*.gir
```

## Shell Theme CSS

Inspect upstream St selectors and class names in the bundled theme gresource:

```bash
THEME=/usr/share/gnome-shell/gnome-shell-theme.gresource
gresource list "$THEME"
gresource extract "$THEME" /org/gnome/shell/theme/gnome-shell-dark.css | rg -n '\.search-entry' -A 10
```
