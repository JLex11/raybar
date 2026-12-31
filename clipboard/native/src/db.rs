use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{os::unix::fs::OpenOptionsExt, path::Path};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn string<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Invalid {key}"))
}

fn integer(params: &Value, key: &str) -> Result<i64, String> {
    params
        .get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("Invalid {key}"))
}

fn entries(db: &Connection) -> Result<Value, String> {
    let mut stmt = db.prepare("SELECT id, type, content, pinned, tag, datetime, metadata, title FROM clipboard ORDER BY datetime DESC").map_err(err)?;
    let rows = stmt
        .query_map([], |row| {
            let metadata: Option<String> = row.get(6)?;
            let metadata = metadata
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .filter(|v| !v.is_null() && v != false && v != 0 && v != "");
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "type": row.get::<_, String>(1)?,
                "content": row.get::<_, String>(2)?,
                "pinned": row.get::<_, i64>(3)? != 0,
                "tag": row.get::<_, Option<String>>(4)?,
                "datetime": row.get::<_, String>(5)?,
                "metadata": metadata,
                "title": row.get::<_, Option<String>>(7)?.unwrap_or_default()
            }))
        })
        .map_err(err)?;
    let mut result = json!({});
    result["entries"] = Value::Array(rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?);
    Ok(result)
}

fn init(db: &mut Option<Connection>, params: &Value) -> Result<Value, String> {
    *db = None;
    let path = match params.get("path") {
        Some(Value::String(path)) => Some(path.as_str()),
        Some(Value::Null) | None => None,
        _ => return Err("SQLite path must end in .db".into()),
    };
    if let Some(path) = path {
        if !path.ends_with(".db") {
            return Err("SQLite path must end in .db".into());
        }
        if let Some(parent) = Path::new(path)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent).map_err(err)?;
        }
    }
    let mut conn = Connection::open(path.unwrap_or(":memory:")).map_err(err)?;
    conn.execute_batch("PRAGMA busy_timeout = 5000;")
        .map_err(err)?;
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    let has_version: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clipboard_version')",
        [], |r| r.get(0),
    ).map_err(err)?;
    let version_row: Option<Option<i64>> = if has_version {
        conn.query_row("SELECT version FROM clipboard_version LIMIT 1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?
    } else {
        None
    };
    let version = version_row.flatten().unwrap_or(0);
    if version > 7 {
        return Err(format!("Unsupported database version: {version}"));
    }
    let backup = path.map(|p| format!("{p}.bak-gda"));
    let pending = path.map(|p| format!("{p}.bak-gda.pending"));
    let already_backed_up = backup.as_ref().is_some_and(|p| Path::new(p).exists())
        && !pending.as_ref().is_some_and(|p| Path::new(p).exists());
    if version == 2 && !already_backed_up {
        if let (Some(backup), Some(pending)) = (backup.as_ref(), pending.as_ref()) {
            if Path::new(pending).exists() && Path::new(backup).exists() {
                std::fs::remove_file(backup).map_err(err)?;
            }
            if !Path::new(pending).exists() {
                std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(pending)
                    .map_err(err)?;
            }
            conn.execute("VACUUM INTO ?", [backup]).map_err(err)?;
        }
    }
    if count == 0 {
        conn.execute_batch("PRAGMA auto_vacuum = INCREMENTAL;")
            .map_err(err)?;
    }
    if version < 7 {
        let tx = conn.transaction().map_err(err)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS clipboard_version (id integer PRIMARY KEY CHECK (id = 1), version integer);").map_err(err)?;
        if version_row.is_none() {
            tx.execute(
                "INSERT OR IGNORE INTO clipboard_version (id, version) VALUES (1, 0)",
                [],
            )
            .map_err(err)?;
        }
        if version == 0 {
            tx.execute_batch("CREATE TABLE IF NOT EXISTS clipboard (id integer NOT NULL UNIQUE PRIMARY KEY AUTOINCREMENT, type text NOT NULL, content text NOT NULL, pinned boolean NOT NULL, tag text, datetime timestamp NOT NULL, metadata text, UNIQUE (type, content));").map_err(err)?;
        }
        if version <= 1 {
            let has_title = {
                let mut stmt = tx.prepare("PRAGMA table_info(clipboard)").map_err(err)?;
                let fields = stmt
                    .query_map([], |row| row.get::<_, String>(1))
                    .map_err(err)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(err)?;
                fields.iter().any(|name| name == "title")
            };
            if !has_title {
                tx.execute_batch("ALTER TABLE clipboard ADD COLUMN title text;")
                    .map_err(err)?;
            }
        }
        if version <= 2 && !already_backed_up {
            let rows = {
                let mut stmt = tx
                    .prepare("SELECT id, type, content FROM clipboard WHERE instr(content, ?) > 0")
                    .map_err(err)?;
                let result = stmt
                    .query_map(["\\\\"], |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    })
                    .map_err(err)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(err)?;
                result
            };
            for (id, kind, content) in rows {
                let unescaped = content.replace("\\\\", "\\");
                let conflict: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM clipboard WHERE type = ? AND content = ? AND id != ?)", params![kind, unescaped, id], |r| r.get(0)).map_err(err)?;
                if conflict {
                    tx.execute("DELETE FROM clipboard WHERE id = ?", [id])
                        .map_err(err)?;
                } else {
                    tx.execute(
                        "UPDATE clipboard SET content = ? WHERE id = ?",
                        params![unescaped, id],
                    )
                    .map_err(err)?;
                }
            }
        }
        if version <= 3 {
            tx.execute_batch("CREATE VIRTUAL TABLE IF NOT EXISTS clipboard_fts USING fts5(content, title, metadata, content='clipboard', content_rowid='id', tokenize='trigram case_sensitive 0');
            CREATE TRIGGER IF NOT EXISTS clipboard_ai AFTER INSERT ON clipboard BEGIN INSERT INTO clipboard_fts(rowid, content, title, metadata) VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, '')); END;
            CREATE TRIGGER IF NOT EXISTS clipboard_ad AFTER DELETE ON clipboard BEGIN INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata) VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, '')); END;
            CREATE TRIGGER IF NOT EXISTS clipboard_au AFTER UPDATE ON clipboard BEGIN INSERT INTO clipboard_fts(clipboard_fts, rowid, content, title, metadata) VALUES ('delete', old.id, old.content, COALESCE(old.title, ''), COALESCE(old.metadata, '')); INSERT INTO clipboard_fts(rowid, content, title, metadata) VALUES (new.id, new.content, COALESCE(new.title, ''), COALESCE(new.metadata, '')); END;
            INSERT INTO clipboard_fts(clipboard_fts) VALUES('rebuild');").map_err(err)?;
        }
        if version <= 4 {
            tx.execute_batch("CREATE TABLE IF NOT EXISTS emoji_usage (char text NOT NULL PRIMARY KEY, kind text NOT NULL, count integer NOT NULL DEFAULT 1, last_used integer NOT NULL); CREATE INDEX IF NOT EXISTS idx_emoji_usage_kind ON emoji_usage (kind, last_used DESC);").map_err(err)?;
        }
        if version == 6 {
            tx.execute_batch("DROP TRIGGER IF EXISTS clipboard_ad_ocr; DROP TABLE IF EXISTS image_ocr_fts; DROP TABLE IF EXISTS image_ocr;").map_err(err)?;
        }
        tx.execute("UPDATE clipboard_version SET version = 7 WHERE id = 1", [])
            .map_err(err)?;
        tx.commit().map_err(err)?;
    }
    if let Some(pending) = pending.as_ref().filter(|p| Path::new(p).exists()) {
        std::fs::remove_file(pending).map_err(err)?;
    }
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .map_err(err)?;
    let result = if params["skipEntries"] == true {
        json!({"entries":[]})
    } else {
        entries(&conn)?
    };
    *db = Some(conn);
    Ok(result)
}

fn conflict(db: &Connection, kind: &str, content: &str) -> Result<Option<i64>, String> {
    db.query_row(
        "SELECT id FROM clipboard WHERE type = ? AND content = ? LIMIT 1",
        params![kind, content],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}

pub fn handle(db: &mut Option<Connection>, op: &str, p: &Value) -> Result<Value, String> {
    if op == "db.init" {
        return init(db, p);
    }
    if op == "db.close" {
        *db = None;
        return Ok(json!({"ok": true}));
    }
    let db = db.as_mut().ok_or("Database is not initialized")?;
    match op {
        "db.entries" => entries(db),
        "db.selectConflict" => {
            Ok(json!({"id": conflict(db, string(p, "type")?, string(p, "content")?)?}))
        }
        "db.insert" => {
            let kind = string(p, "type")?;
            let content = string(p, "content")?;
            let datetime = string(p, "datetime")?;
            let metadata = p.get("metadata").unwrap_or(&Value::Null);
            let stored = if metadata.is_null() || metadata == &json!(false) {
                None
            } else {
                Some(metadata.to_string())
            };
            let id: i64 = db.query_row("INSERT INTO clipboard (type, content, pinned, datetime, metadata) VALUES (?, ?, 0, ?, ?) RETURNING id", params![kind, content, datetime, stored], |r| r.get(0)).map_err(err)?;
            Ok(
                json!({"entry": {"id": id, "type": kind, "content": content, "pinned": false, "tag": null, "datetime": datetime, "metadata": metadata, "title": ""}}),
            )
        }
        "db.updateProperty" => {
            let id = integer(p, "id")?;
            let property = string(p, "property")?;
            let value = p.get("value").unwrap_or(&Value::Null);
            if ![
                "type", "content", "pinned", "tag", "datetime", "metadata", "title",
            ]
            .contains(&property)
            {
                return Err(format!("Invalid update column: {property}"));
            }
            let sql_value = match property {
                "pinned" => SqlValue::Integer(if value.as_bool().unwrap_or(false) {
                    1
                } else {
                    0
                }),
                "metadata" if !value.is_null() => SqlValue::Text(value.to_string()),
                "tag" if value.as_str() == Some("") => SqlValue::Null,
                _ if value.is_null() => SqlValue::Null,
                _ => SqlValue::Text(value.as_str().ok_or("Invalid value")?.to_owned()),
            };
            match db.execute(
                &format!("UPDATE clipboard SET \"{property}\" = ? WHERE id = ?"),
                params![sql_value, id],
            ) {
                Ok(_) => Ok(json!({"conflictId": -1})),
                Err(e)
                    if e.to_string().contains("UNIQUE")
                        && (property == "type" || property == "content") =>
                {
                    let current: Option<(String, String)> = db
                        .query_row(
                            "SELECT type, content FROM clipboard WHERE id = ? LIMIT 1",
                            [id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()
                        .map_err(err)?;
                    let found = if let Some((kind, content)) = current {
                        conflict(
                            db,
                            if property == "type" {
                                value.as_str().unwrap_or("")
                            } else {
                                &kind
                            },
                            if property == "content" {
                                value.as_str().unwrap_or("")
                            } else {
                                &content
                            },
                        )?
                    } else {
                        None
                    };
                    Ok(json!({"conflictId": found.unwrap_or(-1)}))
                }
                Err(e) => Err(err(e)),
            }
        }
        "db.delete" => Ok(
            json!({"deleted": db.execute("DELETE FROM clipboard WHERE id = ?", [integer(p, "id")?]).map_err(err)? > 0}),
        ),
        "db.clear" | "db.deleteOldest" => {
            let ids: Vec<i64> = {
                let (sql, values): (&str, Vec<SqlValue>) = if op == "db.clear" {
                    (
                        if p.get("keepPinnedAndTagged")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                        {
                            "DELETE FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL) RETURNING id"
                        } else {
                            "DELETE FROM clipboard RETURNING id"
                        },
                        vec![],
                    )
                } else {
                    let offset = integer(p, "offset")?;
                    let minutes = integer(p, "olderThanMinutes")?;
                    if minutes > 0 {
                        ("DELETE FROM clipboard WHERE id IN (SELECT id FROM (SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL) ORDER BY datetime DESC LIMIT -1 OFFSET ?) UNION SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL) AND datetime < datetime('now', ?)) RETURNING id", vec![SqlValue::Integer(offset), SqlValue::Text(format!("-{minutes} minutes"))])
                    } else {
                        ("DELETE FROM clipboard WHERE id IN (SELECT id FROM clipboard WHERE NOT (pinned = 1 OR tag IS NOT NULL) ORDER BY datetime DESC LIMIT -1 OFFSET ?) RETURNING id", vec![SqlValue::Integer(offset)])
                    }
                };
                let mut stmt = db.prepare(sql).map_err(err)?;
                let rows = stmt
                    .query_map(rusqlite::params_from_iter(values), |r| r.get(0))
                    .map_err(err)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(err)?;
                rows
            };
            if !ids.is_empty() {
                db.execute_batch("PRAGMA incremental_vacuum(64);")
                    .map_err(err)?;
            }
            Ok(json!({"deleted": ids}))
        }
        _ => Err(format!("Unknown operation: {op}")),
    }
}
