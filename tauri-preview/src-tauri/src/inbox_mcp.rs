use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_ATTACHMENT: u64 = 8 * 1024 * 1024;
const MAX_REQUEST: u64 = 64 * 1024;
const SHARED: &str = "
 FROM transfers t
 LEFT JOIN tauri_preferences item ON item.key = 'agent.item.' || t.id
 LEFT JOIN tauri_preferences peer ON peer.key = 'agent.peer.' || json_extract(t.record, '$.peerId')
 WHERE json_extract(t.record, '$.status') = 'received'
   AND json_extract(t.record, '$.direction') = 'incoming'
   AND (item.value = 'true' OR (peer.value = 'true' AND json_extract(t.record, '$.authenticated') = 1))";
const TOOLS: &[(&str, &str, &[(&str, &str)], &[&str])] = &[
    ("search_local_files", "Search filenames within the configured local scope. Results include path, size and modified timestamp.",
        &[("query", "string")], &["query"]),
    ("list_send_devices", "List online paired devices for sending files", &[], &[]),
    ("send_local_file", "Send one file within the configured scope to an online paired device. The receiver applies its own acceptance settings.",
        &[("path", "string"), ("peerId", "string")], &["path", "peerId"]),
    (
        "list_devices",
        "List sources of shared inbox items",
        &[],
        &[],
    ),
    (
        "list_received_items",
        "List shared inbox items, newest first",
        &[
            ("peerId", "string"),
            ("after", "integer"),
            ("before", "integer"),
            ("kind", "string"),
            ("offset", "integer"),
        ],
        &[],
    ),
    (
        "read_message",
        "Read one shared incoming message",
        &[("id", "string")],
        &["id"],
    ),
    (
        "read_attachment",
        "Read one shared incoming image or text file (up to 8 MiB)",
        &[("id", "string")],
        &["id"],
    ),
];

pub fn run(database: &Path) -> io::Result<()> {
    serve(database, io::stdin().lock(), io::stdout().lock())
}

fn serve(database: &Path, mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        if (&mut input)
            .take(MAX_REQUEST + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() as u64 > MAX_REQUEST {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "MCP request exceeds 64 KiB",
            ));
        }
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let reply = if let Value::Array(batch) = message {
            if batch.len() > 8 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "MCP batch exceeds eight requests",
                ));
            }
            let replies: Vec<_> = batch
                .iter()
                .filter_map(|message| dispatch(database, message))
                .collect();
            if replies.is_empty() {
                None
            } else {
                Some(json!(replies))
            }
        } else {
            dispatch(database, &message)
        };
        if let Some(reply) = reply {
            serde_json::to_writer(&mut output, &reply)?;
            output.write_all(b"\n")?;
            output.flush()?;
        }
    }
}

fn dispatch(database: &Path, message: &Value) -> Option<Value> {
    let id = message.get("id").filter(|id| !id.is_null())?;
    let name = message["params"]["name"].as_str().unwrap_or_default();
    let mut reply = json!({ "jsonrpc": "2.0", "id": id });
    let result = match message["method"].as_str() {
        Some("initialize") => json!({
            "protocolVersion": "2025-03-26", "capabilities": { "tools": {} },
            "serverInfo": { "name": "locallink-inbox", "version": "1.0" }
        }),
        Some("ping") => json!({}),
        Some("tools/list") => {
            json!({ "tools": TOOLS.iter().map(|(name, description, fields, required)| {
            let properties: serde_json::Map<String, Value> = fields.iter().map(|(key, kind)|
                ((*key).to_owned(), json!({ "type": kind }))).collect();
            json!({ "name": name, "description": description, "inputSchema": {
                "type": "object", "properties": properties, "required": required, "additionalProperties": false
            } })
        }).collect::<Vec<_>>() })
        }
        Some("tools/call") if TOOLS.iter().any(|tool| tool.0 == name) => {
            let args = message["params"]
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            call(database, name, args).unwrap_or_else(|error| {
                let mut content = text(error);
                content["isError"] = json!(true);
                content
            })
        }
        _ => {
            reply["error"] = json!({ "code": -32601, "message": "Unknown method" });
            return Some(reply);
        }
    };
    reply["result"] = result;
    Some(reply)
}

fn call(database: &Path, name: &str, args: Value) -> Result<Value, String> {
    let mut db = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "Open LocalLink first")?;
    db.busy_timeout(Duration::from_secs(3)).map_err(db_error)?;
    let read = db.transaction().map_err(db_error)?;
    if !enabled(&read, "agent.enabled", false)? {
        return Err("Agent inbox disabled in LocalLink".to_owned());
    }
    if matches!(
        name,
        "search_local_files" | "list_send_devices" | "send_local_file"
    ) {
        if !enabled(&read, "agent.search", true)? {
            return Err("MCP file search disabled".to_owned());
        }
        let bridge: Option<String> = read
            .query_row(
                "SELECT value FROM tauri_preferences WHERE key = 'agent.nativeBridge'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let bridge = serde_json::from_str(&bridge.ok_or("Open LocalLink first")?)
            .map_err(|_| "Open LocalLink first")?;
        drop(read);
        return crate::agent_bridge::call(bridge, name, args).map(|value| text(value.to_string()));
    }
    match name {
        "list_devices" => {
            let mut query = read
                .prepare(&format!(
                    "SELECT DISTINCT json_extract(t.record, '$.peerId'){SHARED}"
                ))
                .map_err(db_error)?;
            let rows = query
                .query_map([], |row| Ok(json!({ "peerId": row.get::<_, String>(0)? })))
                .map_err(db_error)?;
            let rows = rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?;
            Ok(text(json!(rows).to_string()))
        }
        "list_received_items" => {
            let filter: Filter =
                serde_json::from_value(args).map_err(|_| "Invalid inbox filters")?;
            list(&read, filter)
        }
        "read_message" | "read_attachment" => {
            let id = args["id"].as_str().ok_or("Choose a shared inbox item")?;
            let record: Option<String> = read
                .query_row(
                    &format!("SELECT t.record{SHARED} AND t.id = ?1"),
                    [id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(db_error)?;
            let record: Value = serde_json::from_str(&record.ok_or("Item unavailable")?)
                .map_err(|_| "Item unavailable")?;
            if record["fileRemoved"] == true {
                return Err("Content unavailable".to_owned());
            }
            if name == "read_message" {
                return if record["kind"] == "text" {
                    Ok(text(record["text"].as_str().unwrap_or_default()))
                } else {
                    Err("Content unavailable".to_owned())
                };
            }
            if !enabled(&read, "agent.attachments", true)? {
                return Err("Attachment content access is disabled".to_owned());
            }
            attachment(&record)
        }
        _ => Err("Unknown tool".to_owned()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filter {
    peer_id: Option<String>,
    after: Option<i64>,
    before: Option<i64>,
    kind: Option<String>,
    offset: Option<i64>,
}

fn list(db: &Connection, filter: Filter) -> Result<Value, String> {
    if !matches!(filter.kind.as_deref(), None | Some("message" | "file")) {
        return Err("kind must be message or file".to_owned());
    }
    let mut query = db
        .prepare(&format!(
            "SELECT t.record{SHARED}
         AND (?1 IS NULL OR json_extract(t.record, '$.peerId') = ?1)
         AND (?2 IS NULL OR json_extract(t.record, '$.startedAt') >= ?2)
         AND (?3 IS NULL OR json_extract(t.record, '$.startedAt') < ?3)
         AND (?4 IS NULL OR (?4 = 'message' AND json_extract(t.record, '$.kind') = 'text')
                         OR (?4 = 'file' AND json_extract(t.record, '$.kind') IS NOT 'text'))
         ORDER BY json_extract(t.record, '$.startedAt') DESC, t.id DESC LIMIT 100 OFFSET ?5"
        ))
        .map_err(db_error)?;
    let rows = query
        .query_map(
            params![
                filter.peer_id.filter(|id| !id.is_empty()),
                filter.after,
                filter.before,
                filter.kind,
                filter.offset.unwrap_or(0).max(0)
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(db_error)?;
    let items = rows
        .map(|row| {
            let record: Value =
                serde_json::from_str(&row.map_err(db_error)?).map_err(|_| "Item unavailable")?;
            Ok(json!({
                "id": record["id"], "peerId": record["peerId"], "name": record["name"],
                "startedAt": record["startedAt"], "size": record["size"]
            }))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(text(json!(items).to_string()))
}

fn attachment(record: &Value) -> Result<Value, String> {
    let path = PathBuf::from(record["path"].as_str().ok_or("Content unavailable")?);
    let name = record["name"].as_str().ok_or("Content unavailable")?;
    let extension = Path::new(name)
        .extension()
        .and_then(|part| part.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" => Some("image/png"),
        "jpeg" | "jpg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "txt" | "md" | "log" | "json" | "csv" => None,
        _ => {
            return Ok(text(
                json!({ "name": name, "size": record["size"], "status": "metadata only" })
                    .to_string(),
            ))
        }
    };
    let expected = record["diskIdentity"]
        .as_str()
        .ok_or("File identity unavailable")?;
    if !path.is_absolute() {
        return Err("Content unavailable".to_owned());
    }
    let mut file = crate::file_send::open(&path).map_err(|_| "Inbox item unavailable")?;
    let size = file.metadata().map_err(|_| "Inbox item unavailable")?.len();
    if size > MAX_ATTACHMENT
        || crate::file_send::disk_identity(&file, size).as_deref() != Some(expected)
    {
        return Err("File changed, too large, or identity unavailable".to_owned());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    (&mut file)
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Inbox item unavailable")?;
    if bytes.len() as u64 != size {
        return Err("File changed".to_owned());
    }
    Ok(match mime {
        Some(mime) => {
            json!({ "content": [{ "type": "image", "mimeType": mime, "data": STANDARD.encode(&bytes) }] })
        }
        None => text(String::from_utf8_lossy(&bytes)),
    })
}

fn enabled(db: &Connection, key: &str, fallback: bool) -> Result<bool, String> {
    let value: Option<String> = db
        .query_row(
            "SELECT value FROM tauri_preferences WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(value.map_or(fallback, |value| value == "true"))
}

fn text(value: impl AsRef<str>) -> Value {
    json!({ "content": [{ "type": "text", "text": value.as_ref() }] })
}

fn db_error(_: rusqlite::Error) -> String {
    "Inbox data unavailable".to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_grants_require_authenticated_incoming_items_and_individual_grants_can_be_revoked() {
        let database =
            std::env::temp_dir().join(format!("locallink-mcp-{}.sqlite", uuid::Uuid::new_v4()));
        let db = Connection::open(&database).unwrap();
        db.execute_batch(
            "CREATE TABLE transfers (id TEXT PRIMARY KEY, record TEXT NOT NULL);
             CREATE TABLE tauri_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO tauri_preferences VALUES ('agent.enabled', 'true'), ('agent.peer.peer', 'true');",
        ).unwrap();
        for (id, authenticated, direction) in [
            ("trusted", true, "incoming"),
            ("private", false, "incoming"),
            ("sent", true, "outgoing"),
        ] {
            db.execute(
                "INSERT INTO transfers VALUES (?1, ?2)",
                params![id, json!({
                "id": id, "peerId": "peer", "direction": direction, "authenticated": authenticated,
                "status": "received", "kind": "text", "text": id, "startedAt": 10
            }).to_string()],
            )
            .unwrap();
        }
        let read = |id| call(&database, "read_message", json!({ "id": id }));
        assert_eq!(read("trusted").unwrap(), text("trusted"));
        assert!(read("private").is_err());
        assert!(read("sent").is_err());
        db.execute(
            "INSERT INTO tauri_preferences VALUES ('agent.item.private', 'true')",
            [],
        )
        .unwrap();
        assert_eq!(read("private").unwrap(), text("private"));
        db.execute(
            "UPDATE tauri_preferences SET value = 'false' WHERE key = 'agent.item.private'",
            [],
        )
        .unwrap();
        assert!(read("private").is_err());
        drop(db);
        std::fs::remove_file(database).unwrap();
    }
}
