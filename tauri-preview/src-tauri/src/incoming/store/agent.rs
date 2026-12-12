use super::{error, Store};
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde::Deserialize;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InboxGrant {
    Item,
    Device,
}

impl Store {
    pub(super) fn import_agent_preferences(&mut self) -> Result<(), String> {
        let Some(source) = self.imported.as_mut() else {
            return Ok(());
        };
        let current = self.current.get_mut().map_err(error)?;
        let tx = current
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        if tx
            .query_row(
                "SELECT id FROM agent_profile_import WHERE id = 1",
                [],
                |_| Ok(()),
            )
            .optional()
            .map_err(error)?
            .is_some()
        {
            return Ok(());
        }
        let source = source.get_mut().map_err(error)?;
        let has_settings = source
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
                [],
                |_| Ok(()),
            )
            .optional()
            .map_err(error)?
            .is_some();
        if has_settings {
            let mut query = source
                .prepare(
                    "SELECT key, value FROM settings WHERE
                 key IN ('agent.enabled', 'agent.attachments', 'agent.search', 'agent.searchAll')
                 OR key GLOB 'agent.item.*' OR key GLOB 'agent.peer.*'",
                )
                .map_err(error)?;
            let rows = query
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(error)?;
            for row in rows {
                let (key, value) = row.map_err(error)?;
                if matches!(value.as_str(), "true" | "false") {
                    tx.execute(
                        "INSERT OR IGNORE INTO tauri_preferences (key, value) VALUES (?1, ?2)",
                        (key, value),
                    )
                    .map_err(error)?;
                }
            }
        }
        tx.execute("INSERT INTO agent_profile_import (id) VALUES (1)", [])
            .map_err(error)?;
        tx.commit().map_err(error)
    }

    pub fn inbox_grant(
        &self,
        scope: InboxGrant,
        id: &str,
        grant: Option<bool>,
    ) -> Result<bool, String> {
        if id.is_empty() || id.len() > 256 {
            return Err("Invalid inbox selection".to_owned());
        }
        let key = match scope {
            InboxGrant::Item => format!("agent.item.{id}"),
            InboxGrant::Device => {
                if !id.starts_with("localsend:") {
                    return Err("Invalid LocalLink device".to_owned());
                }
                format!("agent.peer.{id}")
            }
        };
        let mut current = self.current.lock().map_err(error)?;
        let Some(granted) = grant else {
            return current.query_row(
                "SELECT coalesce((SELECT value = 'true' FROM tauri_preferences WHERE key = ?1), 0)",
                [&key], |row| row.get(0),
            ).map_err(error);
        };
        let tx = current
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        if matches!(scope, InboxGrant::Item)
            && tx
                .query_row(
                    "SELECT 1 FROM transfers WHERE id = ?1
             AND json_extract(record, '$.direction') = 'incoming'
             AND json_extract(record, '$.status') = 'received'",
                    [id],
                    |_| Ok(()),
                )
                .optional()
                .map_err(error)?
                .is_none()
        {
            return Err("Inbox item unavailable".to_owned());
        }
        tx.execute(
            "INSERT INTO tauri_preferences (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, if granted { "true" } else { "false" }),
        )
        .map_err(error)?;
        tx.commit().map_err(error)?;
        Ok(granted)
    }
}
