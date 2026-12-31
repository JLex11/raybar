#!/usr/bin/python3
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from urllib.parse import unquote
from pathlib import Path


class ImportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.env = dict(os.environ, GSETTINGS_BACKEND="keyfile", XDG_DATA_HOME=temp.name,
                        XDG_CONFIG_HOME=str(self.root / "config"), HOME=temp.name)
        self.uuid = "fixture@boerdereinar.dev"
        self.old = self.root / self.uuid
        self.old.mkdir()
        self.dest = self.root / "spotlight@nin"
        self.source = self.root / "gnome-shell/extensions" / self.uuid
        self.extension = self.root / "install"
        for folder in (self.source, self.extension):
            (folder / "schemas").mkdir(parents=True)
        self.schema = "org.gnome.shell.extensions.fixture"
        (self.source / "metadata.json").write_text(json.dumps({"uuid": self.uuid, "settings-schema": self.schema}))
        for f in Path("schemas").glob("*.gschema.xml"):
            (self.extension / "schemas" / f.name).write_bytes(f.read_bytes())
            if "clipboard" in f.name:
                xml = f.read_text().replace("spotlight.clipboard", "fixture").replace("spotlight/clipboard", "fixture")
                xml = xml.replace('<key name="show-image-info"',
                                  '<key name="ocr-enabled" type="b"><default>true</default></key>'
                                  '<key name="show-image-info"')
                (self.source / "schemas/fixture.gschema.xml").write_text(xml)
        for folder in (self.source, self.extension):
            subprocess.run(["glib-compile-schemas", "--strict", folder / "schemas"], check=True)
        self.script = self.extension / "clipboard/import-clipboard.js"
        self.script.parent.mkdir()
        self.script.write_bytes(Path("scripts/import-clipboard.js").read_bytes())

    def settings(self, folder, *args):
        return subprocess.check_output(["gsettings", "--schemadir", folder / "schemas", *args],
                                       env=self.env, text=True).strip()

    def migrate(self, success=True):
        result = subprocess.run(["gjs", "-m", self.script], env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def test_custom_database(self):
        original = self.root / "custom;history.db"
        self.settings(self.source, "set", self.schema, "database-location", str(original))
        self.settings(self.source, "set", self.schema + ".image-item", "ocr-enabled", "false")
        self.settings(self.source, "set", self.schema + ".image-item", "show-image-info", "true")
        self.settings(self.source, "set", self.schema, "emoji-skin-tone", "3")
        image = self.old / "images/sample.png"
        image.parent.mkdir()
        image.write_bytes(b"sample")
        with sqlite3.connect(original) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE clipboard(id INTEGER PRIMARY KEY, type TEXT, content TEXT, metadata TEXT, pinned INT);
                CREATE TABLE emoji_usage(char TEXT, count INT);
                INSERT INTO emoji_usage VALUES ('🙂', 5);
                INSERT INTO clipboard VALUES (1, 'Text', 'preserve', NULL, 1);
            """)
            db.execute("INSERT INTO clipboard VALUES (2, 'Image', ?, NULL, 0)", (image.as_uri(),))
            db.commit()
            self.migrate()
            self.assertEqual(db.execute("SELECT content FROM clipboard WHERE id=2").fetchone()[0], image.as_uri())
        db.close()
        copy = sqlite3.connect(self.dest / "clipboard.db")
        self.addCleanup(copy.close)
        self.assertEqual(copy.execute("SELECT count FROM emoji_usage").fetchone(), (5,))
        self.assertEqual(copy.execute("SELECT pinned FROM clipboard WHERE id=1").fetchone(), (1,))
        new_image = self.dest / "images/sample.png"
        self.assertEqual(unquote(copy.execute("SELECT content FROM clipboard WHERE id=2").fetchone()[0]),
                         unquote(new_image.as_uri()))
        self.assertEqual(new_image.read_bytes(), image.read_bytes())
        self.assertEqual(self.dest.stat().st_mode & 0o077, 0)
        schema = "org.gnome.shell.extensions.spotlight"
        self.assertEqual(self.settings(self.extension, "get", schema, "previous-clipboard-interface"), "'Fixture'")
        self.assertEqual(self.settings(self.extension, "get", schema + ".clipboard", "emoji-skin-tone"), "3")
        self.assertEqual(self.settings(self.extension, "get", schema + ".clipboard.image-item", "show-image-info"), "true")
        self.assertIn("conflict", self.migrate(False))

    @unittest.skipUnless(os.getenv("TEST_WORKER"), "requires compiled worker")
    def test_worker_roundtrip(self):
        def run(program, folder, requests):
            operations = [("db.init", {"path": str(folder / "clipboard.db")}), *requests, ("db.close", {})]
            payload = "".join(json.dumps(dict(id=i, op=op, params=params)) + "\n"
                              for i, (op, params) in enumerate(operations, 1))
            command = [program] if Path(program).name == "spotlight-worker" else ["gjs", "-m", program]
            output = subprocess.check_output(command, env=self.env,
                                             input=payload, text=True, timeout=15)
            responses = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
            self.assertEqual(responses[0]["event"], "ready")
            by_id = {r["id"]: r for r in responses if "event" not in r}
            self.assertEqual(len(by_id), len(operations))
            for response in by_id.values():
                self.assertTrue(response["ok"], response)
            return [by_id[i]["result"] for i in range(1, len(operations))]

        image = self.old / "images/example.png"
        image.parent.mkdir()
        image.write_bytes(b"placeholder")
        worker = os.environ["TEST_WORKER"]
        date = "2026-01-01T00:00:00Z"
        run(os.getenv("TEST_SOURCE_WORKER", worker), self.old, [
            ("db.insert", dict(type="Text", content="transfer example", datetime=date, metadata=None)),
            ("db.insert", dict(type="Image", content=image.as_uri(), datetime=date, metadata=None)),
            ("emoji.recordUsage", dict(char="🐶", kind="emoji")),
        ])
        with sqlite3.connect(self.old / "clipboard.db") as source:
            if source.execute("SELECT version FROM clipboard_version").fetchone() == (7,):
                source.executescript("""
                    UPDATE clipboard_version SET version=6;
                    CREATE TABLE image_ocr(entry_id INTEGER PRIMARY KEY, search_text TEXT);
                    CREATE VIRTUAL TABLE image_ocr_fts USING fts5(search_text, content='image_ocr', content_rowid='entry_id');
                    CREATE TRIGGER clipboard_ad_ocr AFTER DELETE ON clipboard BEGIN
                        DELETE FROM image_ocr WHERE entry_id = old.id;
                    END;
                    INSERT INTO image_ocr SELECT id, 'derived' FROM clipboard WHERE type='Image';
                """)
        self.migrate()
        db, search, picker = run(worker, self.dest, [
            ("db.search", dict(query="transfer", pinned=False, excludePinned=False,
                               tag=None, excludeTagged=False, type=None)),
            ("emoji.query", dict(mode="emoji", query="", category="recent", skinTone=0, limit=12)),
        ])
        entries = {entry["type"]: entry for entry in db["entries"]}
        self.assertEqual(search["ids"], [entries["Text"]["id"]])
        self.assertEqual(picker["items"][0]["baseChar"], "🐶")
        self.assertEqual(unquote(entries["Image"]["content"]), unquote((self.dest / "images/example.png").as_uri()))

        with sqlite3.connect(self.dest / "clipboard.db") as migrated:
            self.assertEqual(migrated.execute("SELECT version FROM clipboard_version").fetchone(), (7,))
            self.assertFalse(migrated.execute("SELECT name FROM sqlite_master WHERE name LIKE '%ocr%'").fetchall())

        # Historical rows can mix pretty-printed and malformed metadata.
        content = 'line one\n"quoted" \\ 🐶'
        with sqlite3.connect(self.dest / "clipboard.db") as db:
            db.execute("UPDATE clipboard SET content=?, metadata=?, pinned=1, title=NULL WHERE type='Text'",
                       (content, json.dumps({"notes": [content, None]}, indent=2)))
            db.execute("UPDATE clipboard SET metadata='{' WHERE type='Image'")
        opened, snapshot = run(worker, self.dest, [("db.entries", {})])
        self.assertEqual(opened, snapshot)
        entries = {entry["type"]: entry for entry in opened["entries"]}
        self.assertEqual(entries["Text"]["metadata"], {"notes": [content, None]})
        self.assertEqual(entries["Text"]["content"], content)
        self.assertIs(entries["Text"]["pinned"], True)
        self.assertEqual(entries["Text"]["title"], "")
        self.assertIsNone(entries["Image"]["metadata"])
        with sqlite3.connect(self.dest / "clipboard.db") as migrated:
            migrated.execute("DELETE FROM clipboard WHERE type='Image'")
            self.assertEqual(migrated.execute("PRAGMA integrity_check").fetchone(), ("ok",))

    @unittest.skipUnless(os.getenv("TEST_WORKER"), "requires compiled worker")
    def test_worker_legacy_wal_and_backup(self):
        worker = os.environ["TEST_WORKER"]
        command = [worker] if Path(worker).name == "spotlight-worker" else ["gjs", "-m", worker]
        path = self.root / "legacy.db"
        payload = json.dumps({"id": 1, "op": "db.init", "params": {"path": str(path)}}) + "\n"
        with sqlite3.connect(path) as source:
            source.execute("PRAGMA journal_mode=WAL")
            source.executescript("""
                CREATE TABLE clipboard_version(id INTEGER PRIMARY KEY, version INTEGER);
                INSERT INTO clipboard_version VALUES(1, 2);
                CREATE TABLE clipboard(id INTEGER PRIMARY KEY, type TEXT NOT NULL, content TEXT NOT NULL,
                    pinned BOOLEAN NOT NULL, tag TEXT, datetime TIMESTAMP NOT NULL, metadata TEXT, title TEXT,
                    UNIQUE(type, content));
                CREATE TRIGGER block_version BEFORE UPDATE ON clipboard_version BEGIN SELECT RAISE(ABORT, 'blocked'); END;
            """)
            source.execute("INSERT INTO clipboard VALUES(1, 'Text', ?, 0, NULL, '2026-01-01', NULL, NULL)",
                           (r"one\\two",))
            source.commit()
            def initialize():
                output = subprocess.check_output(command, input=payload, env=self.env, text=True, timeout=15)
                return json.loads(output.splitlines()[1])
            self.assertFalse(initialize()["ok"])
            self.assertEqual(source.execute("SELECT version FROM clipboard_version").fetchone(), (2,))
            self.assertEqual(source.execute("SELECT content FROM clipboard").fetchone(), (r"one\\two",))
            self.assertIsNone(source.execute("SELECT name FROM sqlite_master WHERE name='clipboard_fts'").fetchone())
            with sqlite3.connect(str(path) + ".bak-gda") as backup:
                self.assertEqual(backup.execute("SELECT content FROM clipboard").fetchone(), (r"one\\two",))
            source.execute("DROP TRIGGER block_version")
            source.commit()
            result = initialize()
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["result"]["entries"][0]["content"], r"one\two")
            self.assertEqual(source.execute("SELECT version FROM clipboard_version").fetchone(), (7,))
            self.assertIsNotNone(source.execute("SELECT name FROM sqlite_master WHERE name='emoji_usage'").fetchone())
            self.assertEqual(source.execute("SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'one'").fetchone(), (1,))

    @unittest.skipUnless(os.getenv("TEST_WORKER"), "requires compiled worker")
    def test_worker_existing_backup_and_future_version(self):
        worker = os.environ["TEST_WORKER"]
        command = [worker] if Path(worker).name == "spotlight-worker" else ["gjs", "-m", worker]
        def initialize(path):
            payload = json.dumps({"id": 1, "op": "db.init", "params": {"path": str(path)}}) + "\n"
            output = subprocess.check_output(command, input=payload, env=self.env, text=True, timeout=15)
            return json.loads(output.splitlines()[1])
        path = self.root / "already-backed.db"
        with sqlite3.connect(path) as db:
            db.executescript("""
                CREATE TABLE clipboard_version(id INTEGER PRIMARY KEY, version INTEGER);
                INSERT INTO clipboard_version VALUES(1, 2);
                CREATE TABLE clipboard(id INTEGER PRIMARY KEY, type TEXT NOT NULL, content TEXT NOT NULL,
                    pinned BOOLEAN NOT NULL, tag TEXT, datetime TIMESTAMP NOT NULL, metadata TEXT, title TEXT,
                    UNIQUE(type, content));
            """)
            db.execute("INSERT INTO clipboard VALUES(1, 'Text', ?, 0, NULL, '2026-01-01', NULL, NULL)",
                       (r"one\\two",))
        Path(str(path) + ".bak-gda").write_bytes(b"original backup")
        result = initialize(path)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["result"]["entries"][0]["content"], r"one\\two")
        with sqlite3.connect(path) as db:
            self.assertEqual(db.execute("SELECT version FROM clipboard_version").fetchone(), (7,))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'one'").fetchone(), (1,))
            self.assertIsNotNone(db.execute("SELECT name FROM sqlite_master WHERE name='emoji_usage'").fetchone())
        future = self.root / "future.db"
        with sqlite3.connect(future) as db:
            db.executescript("CREATE TABLE clipboard_version(id INTEGER PRIMARY KEY, version INTEGER); INSERT INTO clipboard_version VALUES(1, 8);")
        before = future.read_bytes()
        result = initialize(future)
        self.assertFalse(result["ok"])
        self.assertIn("Unsupported database version", result["error"])
        self.assertEqual(future.read_bytes(), before)
        self.assertFalse(Path(str(future) + ".bak-gda").exists())

    def test_json_group(self):
        entry = {"type": "Image", "content": (self.old / "images/test.png").as_uri()}
        data = {"entries": [{"type": "Group", "content": "example", "datetime": "2026-01-01T00:00:00Z",
                             "metadata": {"items": [entry]}, "title": None}]}
        (self.old / "clipboard.json").write_text(json.dumps(data))
        actions = self.root / "config" / self.uuid / "actions.json"
        actions.parent.mkdir(parents=True)
        actions.write_text('{"actions":[]}')
        self.migrate()
        saved = json.loads((self.dest / "clipboard.json").read_text())
        item = saved["entries"][0]["metadata"]["items"][0]
        self.assertEqual(unquote(item["content"]), unquote((self.dest / "images/test.png").as_uri()))
        self.assertTrue((self.root / "config/spotlight@nin/actions.json").is_file())

    def test_corrupt_profile(self):
        (self.old / "clipboard.json").write_text("{")
        self.migrate(False)
        self.assertFalse(self.dest.exists())

    def test_enabled_source(self):
        self.settings(self.source, "set", "org.gnome.shell", "enabled-extensions", f"['{self.uuid}']")
        self.assertIn("Disable the original", self.migrate(False))
        self.assertFalse(self.dest.exists())

    def test_missing_selected_backend(self):
        self.settings(self.source, "set", self.schema, "database-backend", "sqlite")
        (self.old / "clipboard.json").write_text('{"entries":[]}')
        self.assertIn("unavailable", self.migrate(False))
        self.assertFalse(self.dest.exists())

    def test_unknown_format(self):
        (self.old / "clipboard.json").write_text('{"version":900,"entries":[]}')
        self.assertIn("Unsupported", self.migrate(False))
        self.assertFalse(self.dest.exists())

    def test_memory_only(self):
        self.settings(self.source, "set", self.schema, "database-backend", "memory")
        self.assertIn("Memory-only", self.migrate(False))
        self.assertFalse(self.dest.exists())


if __name__ == "__main__":
    unittest.main()
