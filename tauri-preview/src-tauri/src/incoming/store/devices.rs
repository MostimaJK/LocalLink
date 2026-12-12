use super::{error, Store};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DevicePatch {
    alias: Option<String>,
    device_type: Option<String>,
    favorite: Option<bool>,
}

impl Store {
    pub(super) fn import_device_directory(&mut self) -> Result<(), String> {
        let Some(imported) = self.imported.as_mut() else { return Ok(()) };
        let source = imported.get_mut().map_err(error)?;
        let has_friends = source.query_row(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'friends'", [], |_| Ok(()),
        ).optional().map_err(error)?.is_some();
        if !has_friends {
            return Ok(());
        }
        let db = self.current.get_mut().map_err(error)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let done = tx.query_row("SELECT 1 FROM device_profile_import WHERE id = 1", [], |_| Ok(()))
            .optional().map_err(error)?.is_some();
        if !done {
            import_devices(source, &tx)?;
            tx.execute("INSERT INTO device_profile_import VALUES (1)", []).map_err(error)?;
        }
        tx.commit().map_err(error)
    }

    pub fn device_directory(&self, active: &[Value]) -> Result<Vec<Value>, String> {
        let mut db = self.current.lock().map_err(error)?;
        let mut remembered = read_directory(&db)?;
        let mut updates = Vec::new();
        let observations: BTreeMap<_, _> = active.iter().filter_map(|row| Some((row["userId"].as_str()?, row))).collect();
        for (&id, &visible) in &observations {
            if !valid_id(id) { continue; }
            let reported = reported_device(visible);
            let saved = remembered.entry(id.to_owned()).or_insert((Value::Null, json!({})));
            if saved.0 != reported {
                updates.push((id, reported.clone()));
                saved.0 = reported;
            }
        }
        if !updates.is_empty() {
            let tx = db.transaction().map_err(error)?;
            for (id, reported) in updates {
                tx.execute(
                    "INSERT INTO known_devices (peer_id, reported) VALUES (?1, ?2)
                     ON CONFLICT(peer_id) DO UPDATE SET reported = excluded.reported",
                    (id, reported.to_string()),
                ).map_err(error)?;
            }
            tx.commit().map_err(error)?;
        }

        let mut devices = Vec::with_capacity(remembered.len());
        for (id, (reported, metadata)) in remembered {
            let mut row = observations.get(id.as_str()).map(|row| (*row).clone())
                .unwrap_or_else(|| json!({
                    "userId": id, "username": reported["username"], "ip": "", "status": "offline", "nearby": false,
                    "deviceType": reported["deviceType"], "localLinkClient": reported["localLinkClient"],
                }));
            if row["trust"].is_null() {
                row["trust"] = self.trust(&db, &id)?;
            }
            row["metadata"] = metadata;
            devices.push(row);
        }
        Ok(devices)
    }

    pub fn edit_device(&self, id: &str, update: Value) -> Result<Value, String> {
        if !valid_id(id) {
            return Err("Invalid device identity".to_owned());
        }
        let patch: DevicePatch = serde_json::from_value(update).map_err(error)?;
        let mut db = self.current.lock().map_err(error)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let raw: String = tx.query_row("SELECT metadata FROM known_devices WHERE peer_id = ?1", [id], |row| row.get(0))
            .optional().map_err(error)?.ok_or("Unknown device")?;
        let mut metadata = serde_json::from_str::<Value>(&raw).map_err(error)?;
        if let Some(alias) = patch.alias {
            if !alias.trim().is_empty() && !valid_alias(&alias) {
                return Err("Device name must contain 1–32 characters without control characters.".to_owned());
            }
            metadata["alias"] = json!(alias.trim());
        }
        if let Some(kind) = patch.device_type {
            if !selectable_type(&kind) {
                return Err("Invalid local device type".to_owned());
            }
            metadata["type"] = json!(kind);
        }
        if let Some(favorite) = patch.favorite {
            metadata["favorite"] = json!(favorite);
        }
        tx.execute("UPDATE known_devices SET metadata = ?2 WHERE peer_id = ?1", (id, metadata.to_string()))
            .map_err(error)?;
        tx.commit().map_err(error)?;
        Ok(metadata)
    }

    pub fn search_device_files(&self, query: &str) -> Result<Vec<String>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        if query.chars().count() > 256 {
            return Err("The search term is too long".to_owned());
        }
        let db = self.current.lock().map_err(error)?;
        let mut select = db.prepare(
            "SELECT DISTINCT json_extract(record, '$.peerId') FROM (
                SELECT record FROM transfers
                WHERE instr(lower(json_extract(record, '$.name')), lower(?1)) > 0
                ORDER BY updated DESC LIMIT 1000
             ) WHERE json_extract(record, '$.peerId') LIKE 'localsend:%'",
        ).map_err(error)?;
        let rows = select.query_map([query], |row| row.get(0)).map_err(error)?;
        rows.map(|result| result.map_err(error)).collect()
    }
}

fn reported_device(visible: &Value) -> Value {
    json!({
        "username": visible["username"],
        "deviceType": visible["deviceType"],
        "localLinkClient": visible["localLinkClient"] == true,
    })
}

type Directory = BTreeMap<String, (Value, Value)>;

fn read_directory(db: &Connection) -> Result<Directory, String> {
    let mut select = db.prepare("SELECT peer_id, reported, metadata FROM known_devices").map_err(error)?;
    let rows = select.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
    }).map_err(error)?;
    rows.map(|row| {
        let (id, reported, metadata) = row.map_err(error)?;
        Ok((id, (serde_json::from_str(&reported).map_err(error)?, serde_json::from_str(&metadata).map_err(error)?)))
    }).collect()
}

fn import_devices(source: &Connection, target: &Connection) -> Result<(), String> {
    let active = source_setting(source, "lastActiveUserId")?;
    let account = source.query_row(
        "SELECT userId FROM users ORDER BY (userId = ?1) DESC LIMIT 1", [active.as_str()], |row| row.get::<_, String>(0),
    ).optional().map_err(error)?;
    let chats = source_setting(source, "userChatIds")?;
    let account_chats = account.as_ref().and_then(|id| chats[id].as_array());
    let mut select = source.prepare("SELECT userId, username FROM friends WHERE userId LIKE 'localsend:%'").map_err(error)?;
    let mut rows = select.query([]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let peer: String = row.get(0).map_err(error)?;
        if !valid_id(&peer) || account_chats.is_some_and(|ids| !ids.iter().any(|id| id == &peer)) {
            continue;
        }
        let username: Option<String> = row.get(1).map_err(error)?;
        let old = match &account {
            Some(account) => source_setting(source, &format!("locallink.device.{account}.{peer}"))?,
            None => Value::Null,
        };
        let detected = old["detectedType"].as_str().filter(|kind| kind.len() <= 32);
        let reported = json!({ "username": username.filter(|name| !name.is_empty()).unwrap_or_else(|| peer.clone()),
            "deviceType": detected, "localLinkClient": old["localLinkClient"] == true });
        let metadata = json!({
            "alias": old["alias"].as_str().filter(|alias| valid_alias(alias)),
            "type": old["type"].as_str().filter(|kind| selectable_type(kind)),
            "favorite": old["favorite"] == true,
        });
        target.execute("INSERT OR IGNORE INTO known_devices VALUES (?1, ?2, ?3)", (&peer, reported.to_string(), metadata.to_string()))
            .map_err(error)?;
    }
    Ok(())
}

fn source_setting(db: &Connection, key: &str) -> Result<Value, String> {
    let value: Option<String> = db.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get(0))
        .optional().map_err(error)?;
    Ok(value.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(Value::Null))
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("localsend:").is_some_and(|token| !token.is_empty() && token.len() <= 128 && !token.chars().any(char::is_control))
}

fn valid_alias(alias: &str) -> bool {
    !alias.trim().is_empty() && alias.trim().chars().count() <= 32 && !alias.chars().any(|ch| {
        ch.is_control() || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

fn selectable_type(kind: &str) -> bool {
    matches!(kind, "unknown" | "phone" | "desktop" | "laptop" | "tablet")
}
