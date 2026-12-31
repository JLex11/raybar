use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::OnceLock,
    time::{SystemTime, UNIX_EPOCH},
};
use unicode_normalization::UnicodeNormalization;

fn data(emoji: bool) -> &'static Vec<Value> {
    static EMOJI: OnceLock<Vec<Value>> = OnceLock::new();
    static KAOMOJI: OnceLock<Vec<Value>> = OnceLock::new();
    if emoji {
        EMOJI.get_or_init(|| {
            serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/emoji.json"))).unwrap()
        })
    } else {
        KAOMOJI.get_or_init(|| {
            serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/kaomoji.json"))).unwrap()
        })
    }
}

fn normalize(s: &str) -> String {
    s.nfd()
        .filter(|c| !('\u{0300}'..='\u{036f}').contains(c))
        .collect::<String>()
        .to_lowercase()
        .trim()
        .to_string()
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

fn text(tuple: &Value, index: usize) -> &str {
    tuple[index].as_str().unwrap()
}

fn result(tuple: &Value, emoji: bool, tone: i64) -> Value {
    let base = text(tuple, 0);
    if emoji {
        let skins = tuple
            .get(5)
            .and_then(Value::as_array)
            .filter(|s| s.len() == 5);
        let ch = skins
            .and_then(|s| usize::try_from(tone - 1).ok().and_then(|i| s.get(i)))
            .and_then(Value::as_str)
            .unwrap_or(base);
        json!({"char":ch,"baseChar":base,"name":text(tuple,1),"esName":text(tuple,2),"kind":"emoji","group":tuple[4],"hasSkinTones":skins.is_some()})
    } else {
        json!({"char":base,"baseChar":base,"name":text(tuple,1),"esName":text(tuple,2),"kind":"kaomoji","hasSkinTones":false})
    }
}

fn usage(db: Option<&Connection>, kind: &str) -> Vec<(String, f64, f64)> {
    let Some(db) = db else { return vec![] };
    let Ok(mut stmt) = db.prepare("SELECT char, count, last_used FROM emoji_usage WHERE kind = ?")
    else {
        return vec![];
    };
    let Ok(rows) = stmt.query_map([kind], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))) else {
        return vec![];
    };
    rows.collect::<Result<Vec<_>, _>>().unwrap_or_default()
}

fn score(count: f64, last_used: f64, now: f64) -> f64 {
    count / (1.0 + ((now - last_used) / 3_600_000.0).max(0.0) / 48.0)
}

fn query(db: Option<&Connection>, params: &Value) -> Result<Value, String> {
    let mode = params["mode"].as_str().ok_or("missing mode")?;
    let emoji = mode == "emoji";
    let category = params["category"].as_str().ok_or("missing category")?;
    let query = params["query"].as_str().ok_or("missing query")?;
    let tone = params["skinTone"].as_i64().ok_or("missing skinTone")?;
    let norm = normalize(query);
    let limit = params["limit"].as_i64().unwrap_or(if !norm.is_empty() {
        120
    } else if emoji {
        240
    } else {
        120
    });
    let entries = data(emoji);
    if emoji {
        let base: String = query
            .chars()
            .filter(|c| !('\u{1f3fb}'..='\u{1f3ff}').contains(c))
            .collect();
        if let Some(tuple) = entries.iter().rev().find(|t| text(t, 0) == base) {
            return Ok(json!({"items":[result(tuple, emoji, tone)],"total":1}));
        }
    }
    let now = now() as f64;
    if !norm.is_empty() {
        let used: HashMap<_, _> = usage(db, mode)
            .into_iter()
            .map(|(ch, c, t)| (ch, score(c, t, now)))
            .collect();
        let terms: Vec<_> = norm.split_whitespace().collect();
        let mut matched: Vec<_> = entries
            .iter()
            .filter_map(|tuple| {
                let keywords = text(tuple, 3);
                if !terms.iter().all(|term| keywords.contains(term)) {
                    return None;
                }
                let en = normalize(text(tuple, 1));
                let es = normalize(text(tuple, 2));
                let rank = if en == norm || es == norm {
                    100.0
                } else if en.starts_with(&norm) || es.starts_with(&norm) {
                    60.0
                } else if keywords.starts_with(&norm) || keywords.contains(&format!(" {norm}")) {
                    30.0
                } else {
                    10.0
                };
                Some((
                    tuple,
                    rank + (used.get(text(tuple, 0)).copied().unwrap_or(0.0) * 2.0).min(20.0),
                ))
            })
            .collect();
        matched.sort_by(|a, b| b.1.total_cmp(&a.1));
        let total = matched.len();
        let end = slice_end(total, limit);
        return Ok(
            json!({"items":matched[..end].iter().map(|(t,_)| result(t,emoji,tone)).collect::<Vec<_>>(),"total":total}),
        );
    }
    if category == "recent" {
        let mut used = usage(db, mode);
        used.sort_by(|a, b| score(b.1, b.2, now).total_cmp(&score(a.1, a.2, now)));
        let mut items = Vec::new();
        for (ch, _, _) in used {
            if let Some(tuple) = entries.iter().rev().find(|t| text(t, 0) == ch) {
                items.push(result(tuple, emoji, tone));
                if items.len() as i64 >= limit {
                    break;
                }
            }
        }
        if items.is_empty() {
            let defaults: &[&str] = if emoji {
                &[
                    "😀", "😂", "🥹", "😍", "🥰", "😎", "🤔", "😅", "😭", "🔥", "✨", "❤️", "👍",
                    "👏", "🙌", "🙏", "🎉", "🚀", "💯", "✅", "⚡", "💡", "👀", "🤝",
                ]
            } else {
                &[
                    "¯\\_(ツ)_/¯",
                    "(╯°□°)╯︵ ┻━┻",
                    "┬─┬ノ( º _ ºノ)",
                    "(づ｡◕‿‿◕｡)づ",
                    "(ಥ﹏ಥ)",
                    "(ง •̀_•́)ง",
                    "(¬_¬)",
                    "(ಠ_ಠ)",
                    "(◕‿◕)",
                    "(*^▽^*)",
                    "(♥‿♥)",
                    "(*/ω＼*)",
                    "(⊙_⊙)",
                    "ʕ•ᴥ•ʔ",
                    "(=^･ω･^=)",
                    "(⌐■_■)",
                ]
            };
            for ch in defaults {
                if let Some(tuple) = entries.iter().rev().find(|t| text(t, 0) == *ch) {
                    items.push(result(tuple, emoji, tone));
                }
            }
        }
        return Ok(json!({"total":items.len(),"items":items}));
    }
    let group = if category.trim().is_empty() {
        Some(0.0)
    } else {
        category.trim().parse::<f64>().ok()
    };
    let matched: Vec<_> = entries
        .iter()
        .filter(|t| {
            if emoji {
                t[4].as_f64() == group && group.is_some()
            } else {
                text(t, 4) == category
            }
        })
        .collect();
    let total = matched.len();
    Ok(
        json!({"items":matched[..slice_end(total, limit)].iter().map(|t| result(t,emoji,tone)).collect::<Vec<_>>(),"total":total}),
    )
}

fn slice_end(len: usize, limit: i64) -> usize {
    if limit < 0 {
        len.saturating_sub(limit.unsigned_abs() as usize)
    } else {
        len.min(limit as usize)
    }
}

pub fn handle(db: Option<&Connection>, op: &str, params: &Value) -> Result<Value, String> {
    match op {
        "emoji.query" => query(db, params),
        "emoji.recordUsage" => {
            if let Some(db) = db {
                let ch = params["char"].as_str().ok_or("missing char")?;
                let kind = params["kind"].as_str().ok_or("missing kind")?;
                db.execute("INSERT INTO emoji_usage (char, kind, count, last_used) VALUES (?, ?, 1, ?) ON CONFLICT(char) DO UPDATE SET count = count + 1, last_used = excluded.last_used", rusqlite::params![ch,kind,now()]).map_err(|e| e.to_string())?;
            }
            Ok(json!({"ok":true}))
        }
        _ => Err(format!("unknown op: {op}")),
    }
}
