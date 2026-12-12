mod agent;
mod devices;
pub use agent::InboxGrant;
mod history;
mod preferences;
mod transfer_center;
pub use transfer_center::TransferFilters;
#[cfg(test)]
mod history_tests;

use super::{millis, Record};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Mutex, time::Duration};

pub struct Store {
    current: Mutex<Connection>,
    imported: Option<Mutex<Connection>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    path: PathBuf,
    disk_identity: String,
}

impl Store {
    pub fn open(database: &Path) -> Result<Self, String> {
        let connection = Connection::open(database).map_err(error)?;
        connection.busy_timeout(Duration::from_secs(3)).map_err(error)?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, record TEXT NOT NULL, updated INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS transfer_conversation
                 ON transfers (json_extract(record, '$.peerId'), json_extract(record, '$.startedAt') DESC, id DESC);
             CREATE TABLE IF NOT EXISTS receipts (peer_id TEXT NOT NULL, receipt_id TEXT NOT NULL, record TEXT NOT NULL,
                 PRIMARY KEY(peer_id, receipt_id));
             CREATE TABLE IF NOT EXISTS peer_trust (peer_id TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS profile_import (id INTEGER PRIMARY KEY CHECK(id=1));
             CREATE TABLE IF NOT EXISTS tauri_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS known_devices (peer_id TEXT PRIMARY KEY, reported TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}');
             CREATE TABLE IF NOT EXISTS device_profile_import (id INTEGER PRIMARY KEY CHECK(id=1));
             CREATE TABLE IF NOT EXISTS agent_profile_import (id INTEGER PRIMARY KEY CHECK(id=1));
             CREATE TRIGGER IF NOT EXISTS revoke_deleted_inbox_item AFTER DELETE ON transfers
             BEGIN
                 DELETE FROM tauri_preferences WHERE key = 'agent.item.' || OLD.id;
             END;",
        ).map_err(error)?;
        let imported_path = database.with_file_name(crate::profile::PROFILE).join("orbit.db");
        let imported = if imported_path.is_file() {
            Some(Mutex::new(Connection::open_with_flags(imported_path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?))
        } else {
            None
        };
        let mut store = Self { current: Mutex::new(connection), imported };
        store.import_history()?;
        store.import_device_directory()?;
        store.import_agent_preferences()?;
        Ok(store)
    }

    pub fn receive_policy(&self, peer: &str, bytes: u64, proven: bool) -> Result<(bool, bool, Option<f64>), String> {
        let current = self.current.lock().map_err(error)?;
        let trust = if proven { self.trust(&current, peer)? } else { Value::Null };
        let limit = self.preference(&current, "locallink.largeTransferGB")?
            .or(self.setting("locallink.largeTransferGiB")?)
            .and_then(|value| value.as_f64()).filter(|number| number.is_finite() && *number > 0.0)
            .unwrap_or(10.0);
        let paired = trust["paired"] == true;
        let large = bytes as f64 > limit * 1e9;
        Ok((paired && !large && trust["autoReceive"] == true, paired, large.then_some(limit)))
    }

    pub fn pair(&self, peer: &str, alias: &str) -> Result<(), String> {
        let mut current = self.current.lock().map_err(error)?;
        let tx = current.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(error)?;
        if self.trust(&tx, peer)?["paired"] != true {
            tx.execute(
                "INSERT INTO peer_trust VALUES (?1, ?2) ON CONFLICT(peer_id) DO UPDATE SET value=excluded.value",
                (peer, json!({ "paired": true, "alias": alias, "autoReceive": false }).to_string()),
            ).map_err(error)?;
        }
        tx.commit().map_err(error)
    }

    pub fn trust_for(&self, peer: &str) -> Result<Value, String> {
        let current = self.current.lock().map_err(error)?;
        self.trust(&current, peer)
    }

    pub fn change_trust(&self, peer: &str, auto_receive: Option<bool>, revoke: bool) -> Result<(), String> {
        let mut current = self.current.lock().map_err(error)?;
        let tx = current.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(error)?;
        let mut trust = self.trust(&tx, peer)?;
        if trust["paired"] != true {
            return Err("Pair this device first".to_owned());
        }
        if revoke {
            trust = json!({});
        } else if let Some(auto_receive) = auto_receive {
            trust["autoReceive"] = json!(auto_receive);
        } else {
            return Err("Invalid trust permission".to_owned());
        }
        tx.execute("INSERT INTO peer_trust VALUES (?1, ?2) ON CONFLICT(peer_id) DO UPDATE SET value=excluded.value",
            (peer, trust.to_string())).map_err(error)?;
        tx.commit().map_err(error)
    }

    fn trust(&self, current: &Connection, peer: &str) -> Result<Value, String> {
        let local: Option<String> = current.query_row("SELECT value FROM peer_trust WHERE peer_id=?1", [peer], |row| row.get(0))
            .optional().map_err(error)?;
        let value = match local {
            Some(value) => Some(serde_json::from_str::<Value>(&value).map_err(error)?),
            None => self.setting(&format!("locallink.trust.{peer}"))?,
        };
        Ok(value.filter(Value::is_object).unwrap_or_else(|| json!({})))
    }

    pub fn browser_receipt_limit(&self) -> Option<Duration> {
        let value = self.setting("locallink.receiptMinutes").ok()??;
        let minutes = value.as_f64().or_else(|| value.as_str()?.parse().ok())?;
        if !minutes.is_finite() || minutes <= 0.0 { return None; }
        Some(Duration::from_secs_f64(minutes.min(1440.0) * 60.0))
    }

    pub fn source_loaded(&self) -> bool {
        self.imported.is_some()
    }

    pub fn alias(&self) -> Result<Option<String>, String> {
        let Some(database) = &self.imported else { return Ok(None) };
        let database = database.lock().map_err(error)?;
        database.query_row("SELECT username FROM users LIMIT 1", [], |row| row.get::<_, Option<String>>(0))
            .optional().map(Option::flatten).map_err(error)
    }

    pub fn setting(&self, key: &str) -> Result<Option<Value>, String> {
        let Some(database) = &self.imported else { return Ok(None) };
        let database = database.lock().map_err(error)?;
        let value: Option<String> = database.query_row("SELECT value FROM settings WHERE key=?1", [key], |row| row.get(0))
            .optional().map_err(error)?;
        Ok(value.map(|value| serde_json::from_str(&value).unwrap_or(Value::String(value))))
    }

    pub fn save(&self, record: &Record) -> Result<(), String> {
        let json = serde_json::to_string(record).map_err(error)?;
        let mut connection = self.current.lock().map_err(error)?;
        let tx = connection.transaction().map_err(error)?;
        tx.execute(
            "INSERT INTO transfers VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET record=excluded.record, updated=excluded.updated",
            (record.id.to_string(), &json, millis()),
        ).map_err(error)?;
        if let Some(receipt) = record.receipt_id.as_ref().filter(|_| {
            record.status == "received" && record.authenticated && record.disk_identity.is_some()
        }) {
            tx.execute(
                "INSERT INTO receipts VALUES (?1, ?2, ?3)
                 ON CONFLICT(peer_id, receipt_id) DO UPDATE SET record=excluded.record",
                (&record.peer_id, receipt, &json),
            ).map_err(error)?;
        }
        tx.commit().map_err(error)
    }

    pub fn save_browser_record(&self, record: &Value) -> Result<(), String> {
        let id = record["id"].as_str().ok_or("Missing browser transfer ID")?;
        let data = serde_json::to_string(record).map_err(error)?;
        let db = self.current.lock().map_err(error)?;
        db.execute(
            "INSERT INTO transfers VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET record=excluded.record, updated=excluded.updated",
            (id, data, millis()),
        ).map_err(error)?;
        Ok(())
    }

    pub fn confirm(&self, peer: &str, ids: &[String]) -> Result<Vec<String>, String> {
        let mut receipts = Vec::new();
        {
            let connection = self.current.lock().map_err(error)?;
            let mut get = connection.prepare("SELECT record FROM receipts WHERE peer_id=?1 AND receipt_id=?2")
                .map_err(error)?;
            for id in ids {
                let json: Option<String> = get.query_row((peer, id), |row| row.get(0)).optional().map_err(error)?;
                if let Some(receipt) = json.and_then(|json| serde_json::from_str::<Receipt>(&json).ok()) {
                    receipts.push((id, receipt));
                }
            }
        }
        let mut confirmed = Vec::new();
        for (id, receipt) in receipts {
            let same = crate::file_send::open(&receipt.path).ok().and_then(|file| {
                let metadata = file.metadata().ok()?;
                if !metadata.is_file() { return None; }
                crate::file_send::disk_identity(&file, metadata.len())
            }).as_deref() == Some(receipt.disk_identity.as_str());
            if same {
                confirmed.push(id.clone());
            }
        }
        Ok(confirmed)
    }
}

fn error(error: impl std::fmt::Display) -> String {
    error.to_string()
}
