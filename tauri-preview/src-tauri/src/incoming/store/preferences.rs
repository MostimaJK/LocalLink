use super::{error, Store};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

const SHELL_KEYS: &[&str] = &["settings", "networkSettings", "uiState", "locallink.language"];
const MAX_PREFERENCE_BYTES: usize = 256 * 1024;

impl Store {
    pub fn shell_preferences(&self) -> Result<Value, String> {
        let current = self.current.lock().map_err(error)?;
        let mut settings = json!({});
        for key in SHELL_KEYS {
            let override_value = current.query_row("SELECT value FROM tauri_preferences WHERE key = ?1", [key], |row| {
                row.get::<_, String>(0)
            }).optional().map_err(error)?;
            let value = match override_value {
                Some(value) => Some(serde_json::from_str(&value).map_err(error)?),
                None => self.setting(key)?,
            };
            if let Some(value) = value.filter(|value| allowed(key, value)) {
                settings[*key] = value;
            }
        }
        Ok(settings)
    }

    pub fn save_shell_preference(&self, key: &str, value: Value) -> Result<(), String> {
        if !allowed(key, &value) {
            return Err("Invalid LocalLink preference".to_owned());
        }
        let value = serde_json::to_string(&value).map_err(error)?;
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
        "locallink.language" => matches!(value.as_str(), Some("en" | "zh-Hans" | "zh-Hant")),
        _ => false,
    }
}
