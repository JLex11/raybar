mod db;
mod emoji;
mod scripts;

use imagesize::ImageType;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    fs,
    io::{self, BufRead, Read, Write},
    rc::Rc,
};

fn image_info(path: &str) -> Value {
    let Some(meta) = fs::metadata(path).ok().filter(|m| m.is_file()) else {
        return json!({"exists":false, "width":0, "height":0, "size":0, "format":null});
    };
    let unknown = json!({"exists":true, "width":0, "height":0, "size":meta.len(), "format":null});
    let mut buf = Vec::new();
    if fs::File::open(path)
        .and_then(|f| f.take(65536).read_to_end(&mut buf))
        .is_err()
    {
        return unknown;
    }
    let format = match imagesize::image_type(&buf) {
        Ok(ImageType::Png) => "PNG",
        Ok(ImageType::Gif) => "GIF",
        Ok(ImageType::Webp) => "WebP",
        Ok(ImageType::Jpeg) => "JPEG",
        _ => return unknown,
    };
    match imagesize::blob_size(&buf) {
        Ok(size) if size.width > 0 && size.height > 0 => {
            json!({"exists":true, "width":size.width, "height":size.height, "size":meta.len(), "format":format})
        }
        _ => unknown,
    }
}

struct Worker {
    db: Rc<RefCell<Option<Connection>>>,
    scripts: scripts::Scripts,
    languages: Value,
}

impl Worker {
    fn request(&mut self, req: &Value) -> Result<Value, String> {
        let op = req["op"].as_str().ok_or("Missing operation")?;
        let p = &req["params"];
        match op {
            "ping" => Ok(json!({"ok":true})),
            "hljs.listLanguages" => Ok(json!({"languages":self.languages})),
            "hljs.highlight" | "hljs.detect" | "db.search" => {
                self.scripts.call(op, p, self.db.clone())
            }
            "img.info" => Ok(image_info(p["path"].as_str().ok_or("Missing image path")?)),
            "emoji.query" | "emoji.recordUsage" => emoji::handle(self.db.borrow().as_ref(), op, p),
            _ => db::handle(&mut self.db.borrow_mut(), op, p),
        }
    }
}

fn main() -> io::Result<()> {
    let mut worker = Worker {
        db: Rc::default(),
        scripts: Default::default(),
        languages: serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/languages.json")))?,
    };
    let mut out = io::stdout().lock();
    writeln!(
        out,
        "{}",
        json!({"event":"ready","id":0,"languages":worker.languages})
    )?;
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let req = serde_json::from_str::<Value>(&line).unwrap_or_default();
        let mut response = json!({"id":req["id"]});
        match worker.request(&req) {
            Ok(result) => {
                response["ok"] = Value::Bool(true);
                response["result"] = result;
            }
            Err(error) => {
                response["ok"] = Value::Bool(false);
                response["error"] = Value::String(error);
            }
        }
        writeln!(out, "{response}")?;
    }
    Ok(())
}
