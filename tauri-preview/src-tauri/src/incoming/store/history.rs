use super::{error, millis, Store};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

const ACTIVE: &[&str] = &["queued", "preparing", "awaiting", "transferring", "confirming", "receiving", "verifying"];
const DEVICE_HISTORY: &str = "
    SELECT id, record FROM transfers
    WHERE json_extract(record, '$.peerId') = ?1
      AND json_extract(record, '$.status') IN ('received', 'delivered', 'failed', 'cancelled')
      AND (?2 IS NULL OR (
          json_extract(record, '$.startedAt') >= ?2 AND json_extract(record, '$.startedAt') < ?3
      ))";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryFilter {
    peer_id: String,
    from: Option<i64>,
    to: Option<i64>,
    expected: Option<Counts>,
}

#[derive(Default, PartialEq, serde::Serialize, Deserialize)]
struct Counts {
    total: usize,
    incoming: usize,
    outgoing: usize,
}

impl Store {
    pub(super) fn import_history(&mut self) -> Result<(), String> {
        let Some(source) = self.imported.as_mut() else {
            return Ok(());
        };
        let current = self.current.get_mut().map_err(error)?;
        let tx = current.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let imported = tx.query_row("SELECT id FROM profile_import WHERE id = 1", [], |_| Ok(()))
            .optional().map_err(error)?.is_some();
        if !imported {
            copy_history(source.get_mut().map_err(error)?, &tx)?;
            tx.execute("INSERT INTO profile_import VALUES (1)", []).map_err(error)?;
        }
        tx.commit().map_err(error)
    }

    pub fn history(&self) -> Result<Vec<Value>, String> {
        let db = self.current.lock().map_err(error)?;
        let mut select = db.prepare("SELECT record FROM transfers ORDER BY updated DESC, id DESC LIMIT 100").map_err(error)?;
        let rows = select.query_map([], |row| row.get::<_, String>(0)).map_err(error)?;
        rows.map(|row| serde_json::from_str(&row.map_err(error)?).map_err(error)).collect()
    }

    pub fn conversation(&self, peer_id: &str, query: &str, offset: u32) -> Result<Value, String> {
        if !peer_id.starts_with("localsend:") || peer_id.len() > 138 || query.chars().count() > 256 {
            return Err("Invalid conversation selection".to_owned());
        }
        let db = self.current.lock().map_err(error)?;
        let mut select = db.prepare(
            "SELECT record FROM transfers
             WHERE json_extract(record, '$.peerId') = ?1
               AND (?2 = '' OR instr(lower(json_extract(record,'$.name')), lower(?2)) > 0)
             ORDER BY json_extract(record, '$.startedAt') DESC, id DESC
             LIMIT 101 OFFSET ?3",
        ).map_err(error)?;
        let rows = select.query_map((peer_id, query.trim(), offset), |row| row.get::<_, String>(0)).map_err(error)?;
        let mut rows: Vec<Value> = rows.map(|row| serde_json::from_str(&row.map_err(error)?).map_err(error))
            .collect::<Result<_, _>>()?;
        let more = rows.len() > 100;
        rows.truncate(100);
        Ok(json!({ "records": rows, "more": more }))
    }

    pub fn transfer_path(&self, id: &str) -> Result<std::path::PathBuf, String> {
        let db = self.current.lock().map_err(error)?;
        let path: Option<String> = db.query_row(
            "SELECT json_extract(record, '$.path') FROM transfers
             WHERE id = ?1 AND json_extract(record, '$.status') IN ('received','delivered')",
            [id], |row| row.get::<_, Option<String>>(0),
        ).optional().map_err(error)?.flatten();
        path.map(std::path::PathBuf::from).ok_or_else(|| "File is no longer available".to_owned())
    }

    pub fn retry_source(&self, id: &str) -> Result<Value, String> {
        let db = self.current.lock().map_err(error)?;
        let row: Option<String> = db.query_row("SELECT record FROM transfers WHERE id = ?1", [id], |row| row.get(0))
            .optional().map_err(error)?;
        let record: Value = serde_json::from_str(&row.ok_or("Only failed or cancelled sends can be retried")?)
            .map_err(error)?;
        if record["direction"] != "outgoing" || !matches!(record["status"].as_str(), Some("failed" | "cancelled")) {
            return Err("Only failed or cancelled sends can be retried".to_owned());
        }
        if record["legacy"] == true {
            return Err("Select the original file to send it again".to_owned());
        }
        let text = (record["kind"] == "text").then(|| record["text"].as_str()).flatten();
        let previous = record["receiptId"].as_str()
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
            .zip(record["diskIdentity"].as_str())
            .map(|(id, disk)| json!({ "diskIdentity": disk, "receiptId": id }));
        Ok(json!({
            "peerId": record["peerId"], "path": record["path"], "name": record["name"],
            "text": text, "previous": previous,
        }))
    }

    pub fn device_history(&self, filters: Value) -> Result<Value, String> {
        let invalid = "Invalid device history selection";
        let filter: HistoryFilter = serde_json::from_value(filters).map_err(|_| invalid)?;
        if !filter.peer_id.starts_with("localsend:") || filter.peer_id.len() > 138 {
            return Err(invalid.to_owned());
        }
        match (filter.from, filter.to) {
            (None, None) => {}
            (Some(from), Some(to)) if from < to && from >= -9_007_199_254_740_991 && to <= 9_007_199_254_740_991 => {}
            _ => return Err(invalid.to_owned()),
        }
        let mut db = self.current.lock().map_err(error)?;
        let Some(expected) = filter.expected.as_ref() else {
            return Ok(json!(select_history(&db, &filter)?.0));
        };
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
        let (counts, records) = select_history(&tx, &filter)?;
        if counts != *expected {
            return Ok(history_result(counts, true, 0));
        }
        let mut deleted = 0;
        for (id, record) in records {
            deleted += tx.execute("DELETE FROM transfers WHERE id = ?1", [&id]).map_err(error)?;
            if let Some(receipt) = record["receiptId"].as_str().filter(|_| record["status"] == "received") {
                tx.execute("DELETE FROM receipts WHERE peer_id = ?1 AND receipt_id = ?2", (&filter.peer_id, receipt))
                    .map_err(error)?;
            }
        }
        tx.commit().map_err(error)?;
        Ok(history_result(counts, false, deleted))
    }

    pub fn save_outgoing(&self, records: &[crate::file_send::Record]) -> Result<(), String> {
        let mut db = self.current.lock().map_err(error)?;
        let tx = db.transaction().map_err(error)?;
        for record in records {
            let record = serde_json::to_value(record).map_err(error)?;
            let id = record["id"].as_str().ok_or("Missing transfer ID")?;
            tx.execute(
                "INSERT INTO transfers VALUES (?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET record = excluded.record, updated = excluded.updated",
                (id, record.to_string(), millis()),
            ).map_err(error)?;
        }
        tx.commit().map_err(error)
    }
}

fn history_result(counts: Counts, changed: bool, deleted: usize) -> Value {
    json!({ "total": counts.total, "incoming": counts.incoming, "outgoing": counts.outgoing, "changed": changed, "deleted": deleted })
}

type HistorySelection = (Counts, Vec<(String, Value)>);

fn select_history(db: &Connection, filter: &HistoryFilter) -> Result<HistorySelection, String> {
    let mut query = db.prepare(DEVICE_HISTORY).map_err(error)?;
    let mut rows = query.query(params![filter.peer_id, filter.from, filter.to]).map_err(error)?;
    let mut counts = Counts::default();
    let mut records = Vec::new();
    while let Some(row) = rows.next().map_err(error)? {
        let record: String = row.get(1).map_err(error)?;
        let record: Value = serde_json::from_str(&record).map_err(error)?;
        counts.total += 1;
        if record["direction"] == "incoming" {
            counts.incoming += 1;
        } else {
            counts.outgoing += 1;
        }
        if filter.expected.is_some() {
            records.push((row.get(0).map_err(error)?, record));
        }
    }
    Ok((counts, records))
}

fn copy_history(source: &Connection, target: &Connection) -> Result<(), String> {
    let mut query = source.prepare(
        "SELECT id, peerId, startedAt, name, status, direction, payload FROM locallink_transfers ORDER BY startedAt",
    ).map_err(error)?;
    let mut rows = query.query([]).map_err(error)?;
    let mut add_record = target.prepare("INSERT OR IGNORE INTO transfers VALUES (?1, ?2, ?3)").map_err(error)?;
    let mut add_receipt = target.prepare("INSERT OR IGNORE INTO receipts VALUES (?1, ?2, ?3)").map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let id: String = row.get(0).map_err(error)?;
        let peer: String = row.get(1).map_err(error)?;
        let started: i64 = row.get(2).map_err(error)?;
        let status: String = row.get(4).map_err(error)?;
        let payload: String = row.get(6).map_err(error)?;
        let mut record = serde_json::from_str::<Value>(&payload).map_err(error)?;
        if !record.is_object() {
            record = json!({});
        }
        record["id"] = json!(id);
        record["peerId"] = json!(peer);
        record["startedAt"] = json!(started);
        record["name"] = json!(row.get::<_, String>(3).map_err(error)?);
        record["status"] = json!(status);
        record["direction"] = json!(row.get::<_, String>(5).map_err(error)?);
        record["legacy"] = json!(true);
        if ACTIVE.contains(&status.as_str()) {
            record["status"] = json!("failed");
            record["error"] = json!("Transfer interrupted before profile import");
        }
        let serialized = record.to_string();
        let added = add_record.execute((&id, &serialized, started)).map_err(error)?;
        if let Some(receipt) = record["receiptId"].as_str().filter(|_| {
            added != 0 && status == "received" && record["authenticated"] == true
        }) {
            add_receipt.execute((&peer, receipt, &serialized)).map_err(error)?;
        }
    }
    Ok(())
}
