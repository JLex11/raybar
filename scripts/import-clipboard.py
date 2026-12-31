#!/usr/bin/python3
"""Import a disabled local clipboard manager into an unused Spotlight profile."""
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path

from gi.repository import Gio, GLib


DATA = Path(GLib.get_user_data_dir())
CONFIG = Path(GLib.get_user_config_dir())
TARGET = "spotlight@nin"
SCHEMA = "org.gnome.shell.extensions.spotlight"


def settings(folder, name):
    source = Gio.SettingsSchemaSource.new_from_directory(str(folder / "schemas"), None, False)
    schema = source.lookup(name, False)
    if not schema:
        raise ValueError("Cannot find clipboard settings")
    return Gio.Settings.new_full(schema, None, None)


def source_profile():
    for folder in (DATA / "gnome-shell/extensions").glob("*@boerdereinar.dev"):
        slug = folder.name.split("@")[0]
        if not re.fullmatch("[a-z]+", slug) or not (folder / "metadata.json").is_file():
            continue
        metadata = json.loads((folder / "metadata.json").read_text())
        schema = f"org.gnome.shell.extensions.{slug}"
        if metadata.get("uuid") != folder.name or metadata.get("settings-schema") != schema:
            continue
        profile = settings(folder, schema)
        keys = profile.props.settings_schema.list_keys()
        if {"clipboard-history", "database-location", "open-clipboard-dialog-shortcut"} <= set(keys):
            return folder.name, profile
    raise ValueError("No compatible local clipboard installation found")


def setting_changes(old, new):
    schema = new.props.settings_schema
    for key in old.props.settings_schema.list_keys():
        value = old.get_user_value(key)
        if value is None or key in ("database-location", "ocr-enabled", "ocr-languages"):
            continue
        if not schema.has_key(key) or not schema.get_key(key).range_check(value):
            raise ValueError(f"Incompatible setting {key}")
        yield new, key, value
    for child in old.list_children():
        if child not in new.list_children():
            raise ValueError(f"Incompatible settings group {child}")
        yield from setting_changes(old.get_child(child), new.get_child(child))


def relocate(entry, old_images, new_images):
    if not isinstance(entry.get("type"), str) or not isinstance(entry.get("content"), str):
        raise ValueError("Invalid clipboard item")
    if entry.get("type") == "Image":
        uri = entry["content"]
        file = Gio.File.new_for_uri(uri)
        if file.has_parent(Gio.File.new_for_path(str(old_images))):
            entry["content"] = Gio.File.new_for_path(str(new_images / file.get_basename())).get_uri()
    elif entry.get("type") == "Group":
        for item in (entry.get("metadata") or {}).get("items") or []:
            relocate(item, old_images, new_images)


def copy_database(source, target, old_images, new_images):
    if source.suffix == ".json":
        doc = json.loads(source.read_text())
        if not isinstance(doc.get("entries"), list) or doc.get("version", 1) not in (1, 2):
            raise ValueError("Unsupported history format")
        for entry in doc["entries"]:
            if not isinstance(entry.get("datetime"), str) or not GLib.DateTime.new_from_iso8601(
                entry["datetime"], GLib.TimeZone.new_utc()
            ):
                raise ValueError("Invalid clipboard date")
            relocate(entry, old_images, new_images)
        target.write_text(json.dumps(doc, ensure_ascii=False))
        return len(doc["entries"])

    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src, \
            closing(sqlite3.connect(target)) as db:
        # A backup includes committed WAL pages, usage scores and FTS indexes.
        src.backup(db)
        count = db.execute("SELECT count(*) FROM clipboard").fetchone()[0]
        with db:
            for ident, kind, content, meta in db.execute(
                "SELECT id,type,content,metadata FROM clipboard WHERE type IN ('Image','Group')"
            ):
                entry = {"type": kind, "content": content, "metadata": json.loads(meta) if meta else None}
                relocate(entry, old_images, new_images)
                if kind == "Image" and entry["content"] != content:
                    db.execute("UPDATE clipboard SET content=? WHERE id=?", (entry["content"], ident))
                elif kind == "Group" and meta:
                    db.execute("UPDATE clipboard SET metadata=? WHERE id=?", (json.dumps(entry["metadata"]), ident))
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Invalid history database")
        return count


def import_profile(extension):
    uuid, old = source_profile()
    if old.get_string("database-backend") == "memory" or (
        old.get_string("database-backend") == "default" and old.get_boolean("in-memory-database")
    ):
        raise ValueError("Memory-only history must be exported before disabling the original manager")
    shell = Gio.Settings.new("org.gnome.shell")
    if uuid in shell.get_strv("enabled-extensions") and uuid not in shell.get_strv("disabled-extensions"):
        raise ValueError("Disable the original manager before importing")
    main = settings(extension, SCHEMA)
    if main.get_boolean("clipboard-enabled"):
        raise ValueError("Turn off clipboard history in Spotlight before importing")
    new = settings(extension, SCHEMA + ".clipboard")

    source = DATA / uuid
    dest = DATA / TARGET
    actions = CONFIG / uuid / "actions.json"
    output = CONFIG / TARGET / "actions.json"
    if dest.exists() or new.get_string("database-location") or (actions.exists() and output.exists()):
        raise ValueError("Existing Spotlight data would conflict with the import")
    changes = list(setting_changes(old, new))
    changes.append((main, "previous-clipboard-interface", GLib.Variant("s", uuid.split("@")[0].capitalize())))
    for group, key, value in changes:
        current = group.get_user_value(key)
        if not group.is_writable(key) or (current is not None and not current.equal(value)):
            raise ValueError(f"Conflicting Spotlight setting {key}")

    location = old.get_string("database-location")
    base = Path(location) if location else source / "clipboard.db"
    stem = re.sub(r"\.(db|json)$", "", str(base))
    count = 0
    with tempfile.TemporaryDirectory(dir=DATA) as tmp:
        stage = Path(tmp) / "profile"
        stage.mkdir()
        for folder in ("images", "languages"):
            if (source / folder).is_dir():
                shutil.copytree(source / folder, stage / folder)
        if (source / "highlight.min.js").is_file():
            shutil.copy2(source / "highlight.min.js", stage)
        for suffix in (".db", ".json"):
            original = Path(stem + suffix)
            if original.is_file():
                count += copy_database(original, stage / ("clipboard" + suffix), source / "images", dest / "images")
        required_suffix = {"sqlite": ".db", "json": ".json"}.get(old.get_string("database-backend"))
        if required_suffix and not (stage / ("clipboard" + required_suffix)).is_file():
            raise ValueError("Selected history database is unavailable")
        if location and not any(stage.glob("clipboard.*")):
            raise ValueError("Custom database is unavailable")
        if actions.exists():
            config = json.loads(actions.read_text())
            if not isinstance(config.get("actions"), list):
                raise ValueError("Invalid actions file")
        if main.get_boolean("clipboard-enabled") or dest.exists():
            raise ValueError("Spotlight was activated during import")
        stage.rename(dest)
        applied = []
        created = False
        try:
            if actions.exists():
                output.parent.mkdir(parents=True, exist_ok=True)
                with output.open("x") as file:
                    created = True
                    json.dump(config, file)
            for group, key, value in changes:
                if group.get_user_value(key) is None:
                    if not group.set_value(key, value):
                        raise ValueError(f"Failed to apply {key}")
                    applied.append((group, key))
            Gio.Settings.sync()
            for group, key, value in changes:
                if not group.get_value(key).equal(value):
                    raise ValueError(f"Failed to verify {key}")
        except Exception:
            for group, key in applied:
                group.reset(key)
            Gio.Settings.sync()
            if created:
                output.unlink()
            dest.rename(stage)
            raise
    print(f"Imported {count} {'record' if count == 1 else 'records'}. Enable clipboard history to use this profile.")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        import_profile(Path(__file__).resolve().parents[1])
    except (ValueError, OSError, sqlite3.Error, GLib.Error, KeyError, TypeError, AttributeError) as error:
        sys.exit(str(error))
