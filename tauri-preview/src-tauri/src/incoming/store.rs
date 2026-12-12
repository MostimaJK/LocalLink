use super::{millis, Record};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use std::{path::{Path, PathBuf}, sync::Mutex, time::Duration};

pub struct Store(Mutex<Connection>);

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
             CREATE TABLE IF NOT EXISTS receipts (peer_id TEXT NOT NULL, receipt_id TEXT NOT NULL, record TEXT NOT NULL,
                 PRIMARY KEY(peer_id, receipt_id));",
        ).map_err(error)?;
        Ok(Self(Mutex::new(connection)))
    }

    pub fn save(&self, record: &Record) -> Result<(), String> {
        let json = serde_json::to_string(record).map_err(error)?;
        let mut connection = self.0.lock().map_err(error)?;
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

    pub fn confirm(&self, peer: &str, ids: &[String]) -> Result<Vec<String>, String> {
        let mut receipts = Vec::new();
        {
            let connection = self.0.lock().map_err(error)?;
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
