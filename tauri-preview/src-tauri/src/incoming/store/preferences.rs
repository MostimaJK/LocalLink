use super::{error, Store};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};

const SHELL_KEYS: &[&str] = &[
    "settings", "networkSettings", "uiState", "locallink.language", "locallink.largeTransferGB",
    "locallink.runInBackground", "locallink.openAfterReceive", "locallink.transferNotifications",
    "agent.enabled", "agent.attachments",
];
const MAX_PREFERENCE_BYTES: usize = 256 * 1024;

impl Store {
    pub fn shell_preferences(&self) -> Result<Value, String> {
        let current = self.current.lock().map_err(error)?;
        let mut settings = json!({});
        for key in SHELL_KEYS {
            let mut value = self.preference(&current, key)?;
            if value.is_none() && *key == "locallink.largeTransferGB" {
                value = self.setting("locallink.largeTransferGiB")?;
            }
            if let Some(value) = value.filter(|value| allowed(key, value)) {
                settings[*key] = value;
            }
        }
        Ok(settings)
    }

    pub fn live_preference(&self, key: &str) -> Result<Option<Value>, String> {
        let current = self.current.lock().map_err(error)?;
        self.preference(&current, key)
    }

    pub(super) fn preference(&self, current: &Connection, key: &str) -> Result<Option<Value>, String> {
        let value: Option<String> = current.query_row(
            "SELECT value FROM tauri_preferences WHERE key = ?1", [key], |row| row.get(0),
        ).optional().map_err(error)?;
        match value {
            Some(value) => Ok(Some(serde_json::from_str(&value).map_err(error)?)),
            None => self.setting(key),
        }
    }

    pub fn save_receive_directory(&self, path: &std::path::Path) -> Result<(), String> {
        let path = path.to_str().ok_or("Invalid receive directory")?;
        self.write_preference("locallink.receiveDir", &json!(path))
    }

    pub fn save_shell_preference(&self, key: &str, value: Value) -> Result<(), String> {
        if !allowed(key, &value) {
            return Err("Invalid LocalLink preference".to_owned());
        }
        self.write_preference(key, &value)
    }

    pub(super) fn write_preference(&self, key: &str, value: &Value) -> Result<(), String> {
        let value = serde_json::to_string(value).map_err(error)?;
        if value.len() > MAX_PREFERENCE_BYTES {
            return Err("LocalLink preference is too large".to_owned());
        }
        self.current.lock().map_err(error)?.execute(
            "INSERT INTO tauri_preferences VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        ).map_err(error)?;
        Ok(())
    }
}

fn allowed(key: &str, value: &Value) -> bool {
    match key {
        "settings" | "networkSettings" | "uiState" => value.is_object(),
        "locallink.runInBackground" | "locallink.openAfterReceive" | "locallink.transferNotifications"
        | "agent.enabled" | "agent.attachments" => value.is_boolean(),
        "locallink.language" => matches!(value.as_str(), Some("en" | "zh-Hans" | "zh-Hant")),
        "locallink.largeTransferGB" => value.as_f64().is_some_and(|number| number.is_finite() && number > 0.0),
        _ => false,
    }
}
