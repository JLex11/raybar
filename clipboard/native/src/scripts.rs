use rquickjs::{function::Func, CatchResultExt, Context, Function, Runtime};
use rusqlite::{params_from_iter, Connection};
use serde_json::{json, Value};
use std::{cell::RefCell, rc::Rc};

type Database = Rc<RefCell<Option<Connection>>>;

// Only the bundled search parser can submit SQL. Search terms stay bound parameters.
fn select(db: &Connection, sql: &str, bindings: Vec<String>) -> rusqlite::Result<String> {
    let mut stmt = db.prepare_cached(sql)?;
    if !stmt.readonly() {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let ids_only = stmt.column_count() == 1;
    let rows = stmt
        .query_map(params_from_iter(bindings), |row| {
            let id = row.get::<_, i64>(0)?;
            if ids_only {
                return Ok(json!({"id":id}));
            }
            Ok(
                json!({"id":id,"type":row.get::<_,String>(1)?,"content":row.get::<_,String>(2)?,
          "title":row.get::<_,Option<String>>(3)?,"metadata":row.get::<_,Option<String>>(4)?}),
            )
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(rows).to_string())
}

#[derive(Default)]
pub struct Scripts {
    search: Option<Context>,
    highlight: Option<Context>,
}

impl Scripts {
    pub fn call(&mut self, op: &str, p: &Value, db: Database) -> Result<Value, String> {
        let search = op == "db.search";
        let (slot, name, source) = if search {
            (
                &mut self.search,
                "search",
                include_str!(concat!(env!("OUT_DIR"), "/search.js")),
            )
        } else {
            (
                &mut self.highlight,
                "highlight",
                include_str!(concat!(env!("OUT_DIR"), "/highlight.js")),
            )
        };
        if slot.is_none() {
            let runtime = Runtime::new().map_err(|e| e.to_string())?;
            runtime.set_max_stack_size(2 * 1024 * 1024);
            let context = Context::full(&runtime).map_err(|e| e.to_string())?;
            context.with(|ctx| {
                if search {
                    let query = move |sql: String, args: Vec<String>| -> rquickjs::Result<String> {
                        let db = db.borrow();
                        let conn = db.as_ref().ok_or_else(|| {
                            rquickjs::Error::new_from_js_message(
                                "SQLite",
                                "rows",
                                "Database is closed",
                            )
                        })?;
                        select(conn, &sql, args).map_err(|e| {
                            rquickjs::Error::new_from_js_message("SQLite", "rows", e.to_string())
                        })
                    };
                    ctx.globals()
                        .set("selectRows", Func::from(query))
                        .map_err(|e| e.to_string())?;
                }
                ctx.eval::<(), _>(source)
                    .catch(&ctx)
                    .map_err(|e| e.to_string())
            })?;
            *slot = Some(context);
        }
        let result = slot.as_ref().unwrap().with(|ctx| {
            let f: Function = ctx.globals().get(name).map_err(|e| e.to_string())?;
            let input = p.to_string();
            let output: rquickjs::Result<String> = if search {
                f.call((input,))
            } else {
                f.call((op, input))
            };
            output.catch(&ctx).map_err(|e| e.to_string())
        })?;
        serde_json::from_str(&result).map_err(|e| e.to_string())
    }
}
