---
name: code-review-checklist
description: >-
  Mandatory review checklist for Spotlight JavaScript, CSS, GSettings schema,
  and runtime changes. Use when reviewing pull requests, auditing diffs, or
  verifying changes before reporting completion.
---

# Code Review Checklist

Every change must pass these checks before merging.

## Critical Correctness

- [ ] **Lifecycle symmetry**: Every object created in `enable()` is destroyed in `disable()`, every signal is disconnected, and every widget added to chrome is removed.
- [ ] **No GObject constructor JS-only properties**: Do not pass `_foo` inside `new St.Widget({...})`; assign `item._foo = value` after construction.
- [ ] **Scoped `try/catch`**: Only for file I/O, JSON parsing, regex, and genuinely external data.
- [ ] **Scoped optional chaining**: Only for genuinely nullable objects, never for guaranteed methods or properties.
- [ ] **No module-scope runtime state**: Only static data structures at file scope; no instances, signals, or main-loop sources.

## Process Isolation and Imports

- [ ] **Shell files** do not import `Gtk`, `Gdk`, or `Adw`.
- [ ] **Prefs files** do not import `St`, `Clutter`, `Meta`, or `Shell`.
- [ ] **ESM only**: No deprecated `imports.gi.*` or `imports.misc.*` imports.

## Signal Management

- [ ] **`connectObject`** for signals that clean up together with an owner.
- [ ] **Plain `connect` with stored IDs** only for signals that must persist across open/close cycles.
- [ ] **No mixed lifetimes** on the same `(GObject, owner)` pair (`disconnectObject(owner)` wipes every handler for that owner).

## Style and Maintainability

- [ ] **`enable()` and `disable()` are adjacent** in `extension.js`.
- [ ] **Comments explain why**, use sentence case with light punctuation, and never form blocks of four or more consecutive lines without intervening code.
- [ ] **No LLM phrasing** (such as "here we", "let's", "note that") and **no references to other extensions by name**.
- [ ] **CSS uses only `/* */` block comments**, never `//` line comments.
- [ ] **`-st-icon-style: requested`** on icon actors so symbolic and regular icons render properly.

## Verification

- [ ] **`node --check`** passes on all modified JavaScript files.
- [ ] **`glib-compile-schemas --strict`** passes when the schema changes.
- [ ] **Tested on supported GNOME Shell Wayland** (45-51) for runtime changes.
- [ ] **Opening Spotlight inside Overview and App Grid** works without blanking when typing.
- [ ] **Enable -> Disable -> Enable cycle** works without restarting the shell.
