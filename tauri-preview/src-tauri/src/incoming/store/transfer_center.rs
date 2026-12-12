use super::{error, millis, Store};
use rusqlite::{named_params, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

const PAGE_SIZE: usize = 100;
const TRANSFER_ROWS: &str = "
    WITH candidates AS (
        SELECT record FROM transfers
        UNION ALL
        SELECT value FROM json_each(:active)
        WHERE NOT EXISTS (SELECT 1 FROM transfers WHERE id = json_extract(value, '$.id'))
    ), details AS (
        SELECT record, json_extract(record, '$.peerId') AS peer,
               json_extract(record, '$.startedAt') AS time, json_extract(record, '$.id') AS id,
               json_extract(record, '$.name') AS name, json_extract(record, '$.status') AS status,
               json_extract(record, '$.direction') AS direction FROM candidates
    )
    SELECT record FROM details
    WHERE (:peer IS NULL OR peer = :peer)
      AND (:direction IS NULL OR direction = :direction)
      AND (:filter_status IS NULL OR status IN (SELECT value FROM json_each(:filter_status)))
      AND (:query = '' OR instr(lower(name), lower(:query)) > 0)
      AND (:start IS NULL OR time >= :start)
      AND (:end IS NULL OR time < :end)
      AND (NOT :files OR json_extract(record, '$.path') IS NOT NULL OR json_extract(record, '$.fileRemoved') = 1)
      AND (:kind IS NULL OR CASE :kind
        WHEN 'image' THEN lower(name) GLOB '*.png' OR lower(name) GLOB '*.jpg' OR lower(name) GLOB '*.jpeg'
                            OR lower(name) GLOB '*.webp' OR lower(name) GLOB '*.gif'
        WHEN 'text' THEN lower(name) GLOB '*.txt'
        WHEN 'archive' THEN lower(name) GLOB '*.zip' OR lower(name) GLOB '*.7z' OR lower(name) GLOB '*.rar'
      END)
    ORDER BY time DESC, id DESC LIMIT :limit OFFSET :offset";

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct TransferFilters {
    query: String,
    peer_id: Option<String>,
    direction: Option<Direction>,
    statuses: Option<Vec<Status>>,
    from: Option<u64>,
    to: Option<u64>,
    files_only: bool,
    kind: Option<FileKind>,
    offset: u32,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued, Preparing, Awaiting, Transferring, Confirming, Receiving, Verifying,
    Received, Delivered, Failed, Cancelled,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction { Incoming, Outgoing }

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum FileKind { Image, Text, Archive }

impl TransferFilters {
    pub fn needs_active(&self) -> bool {
        self.statuses.as_ref().is_none_or(|statuses| statuses.iter().any(|status| matches!(status,
            Status::Queued | Status::Preparing | Status::Awaiting | Status::Transferring |
            Status::Confirming | Status::Receiving | Status::Verifying)))
    }
}

impl Store {
    pub fn transfer_rows(&self, filters: TransferFilters, active: &[Value]) -> Result<Value, String> {
        if filters.query.chars().count() > 256 ||
            filters.peer_id.as_ref().is_some_and(|peer| peer.len() > 138) ||
            filters.statuses.as_ref().is_some_and(|statuses| statuses.len() > 11) ||
            matches!((filters.from, filters.to), (Some(from), Some(to)) if from >= to) {
            return Err("Invalid transfer filter".to_owned());
        }
        let statuses = filters.statuses.as_ref().map(serde_json::to_string).transpose().map_err(error)?;
        let direction = filters.direction.as_ref().map(|value| match value {
            Direction::Incoming => "incoming", Direction::Outgoing => "outgoing",
        });
        let kind = filters.kind.as_ref().map(|value| match value {
            FileKind::Image => "image", FileKind::Text => "text", FileKind::Archive => "archive",
        });
        let ephemeral = serde_json::to_string(active).map_err(error)?;
        let db = self.current.lock().map_err(error)?;
        let mut select = db.prepare(TRANSFER_ROWS).map_err(error)?;
        let rows = select.query_map(named_params! {
            ":active": ephemeral, ":peer": filters.peer_id, ":direction": direction, ":filter_status": statuses,
            ":query": filters.query.trim(), ":start": filters.from, ":end": filters.to, ":files": filters.files_only,
            ":kind": kind, ":limit": PAGE_SIZE + 1, ":offset": filters.offset,
        }, |row| row.get::<_, String>(0)).map_err(error)?;
        let mut items: Vec<Value> = rows.map(|row| serde_json::from_str(&row.map_err(error)?).map_err(error))
            .collect::<Result<_, _>>()?;
        let more = items.len() > PAGE_SIZE;
        items.truncate(PAGE_SIZE);
        Ok(json!({ "records": items, "more": more }))
    }

    pub fn remove_record(&self, id: &str) -> Result<(), String> {
        let mut db = self.current.lock().map_err(error)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let deleted = tx.execute(
            "DELETE FROM transfers WHERE id = ?1 AND json_extract(record,'$.status') IN ('received','delivered','failed','cancelled')",
            [id],
        ).map_err(error)?;
        if deleted == 0 {
            return Err("Only a finished transfer record can be removed".to_owned());
        }
        tx.execute("DELETE FROM receipts WHERE json_extract(record,'$.id') = ?1", [id]).map_err(error)?;
        tx.commit().map_err(error)
    }

    pub fn received_record(&self, id: &str) -> Result<Value, String> {
        let db = self.current.lock().map_err(error)?;
        let data: Option<String> = db.query_row(
            "SELECT record FROM transfers WHERE id = ?1
             AND json_extract(record,'$.direction') = 'incoming' AND json_extract(record,'$.status') = 'received'
             AND json_extract(record,'$.path') IS NOT NULL",
            [id], |row| row.get(0),
        ).optional().map_err(error)?;
        serde_json::from_str(&data.ok_or("Only received files can be cleaned up")?).map_err(error)
    }

    pub fn mark_received_removed(&self, id: &str, path: &Path) -> Result<(), String> {
        let path = path.to_str().ok_or("Invalid received file path")?;
        let mut db = self.current.lock().map_err(error)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let changed = tx.execute(
            "UPDATE transfers SET record = json_set(record, '$.path', NULL, '$.fileRemoved', json('true')), updated = ?3
             WHERE id = ?1 AND json_extract(record,'$.path') = ?2",
            (id, path, millis()),
        ).map_err(error)?;
        if changed == 0 {
            return Err("The transfer record changed during cleanup".to_owned());
        }
        tx.execute("DELETE FROM receipts WHERE json_extract(record,'$.id') = ?1", [id]).map_err(error)?;
        tx.commit().map_err(error)
    }
}
