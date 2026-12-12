use crate::{everything::Everything, search};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, path::{Path, PathBuf}, time::Duration};

pub struct LocalSearch {
    db: Connection,
    folder: Option<PathBuf>,
    use_index: bool,
    results: HashSet<PathBuf>,
    everything: Everything,
}

impl LocalSearch {
    pub fn open(data: &Path, cache: &Path) -> Result<Self, String> {
        fs::create_dir_all(data).map_err(|error| error.to_string())?;
        let db = Connection::open(data.join("preview.sqlite")).map_err(db_error)?;
        db.busy_timeout(Duration::from_secs(3)).map_err(db_error)?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS local_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .map_err(db_error)?;
        let legacy_path = data.join("electron-profile/orbit.db");
        let legacy = if legacy_path.is_file() {
            Some(Connection::open_with_flags(legacy_path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_error)?)
        } else {
            None
        };
        let mut folder = lookup(&db, "SELECT value FROM local_settings WHERE key=?1", "searchFolder")?.filter(|folder| !folder.is_empty());
        let mut use_index = lookup(&db, "SELECT value FROM local_settings WHERE key=?1", "searchIndex")?.map(|value| value == "true");
        if let Some(legacy) = legacy {
            if folder.is_none() {
                folder = lookup(&legacy, "SELECT value FROM settings WHERE key=?1", "search.manualFolder")?
                    .filter(|value| !value.is_empty())
                    .and_then(|value| match serde_json::from_str::<Value>(&value) {
                        Ok(Value::String(folder)) => Some(folder),
                        Err(_) => Some(value),
                        _ => None,
                    })
                    .filter(|folder| !folder.is_empty());
            }
            if use_index.is_none() {
                use_index = Some(lookup(&legacy, "SELECT value FROM settings WHERE key=?1", "search.useIndex")?.as_deref() != Some("false"));
            }
        }
        Ok(Self {
            db,
            folder: folder.map(PathBuf::from),
            use_index: use_index.unwrap_or(true),
            results: HashSet::new(),
            everything: Everything::new(cache.to_path_buf(), data.join("search-index")),
        })
    }

    pub fn add_to_snapshot(&self, snapshot: &mut Value) {
        snapshot["searchFolder"] = json!(self.folder.as_deref().unwrap_or_else(|| Path::new("")));
        snapshot["searchIndex"] = json!(self.use_index);
    }

    pub fn set_folder(&mut self, folder: &Path) -> Result<PathBuf, String> {
        let folder = folder.canonicalize().map_err(|_| "Choose a search folder")?;
        if !folder.is_dir() {
            return Err("Choose a search folder".to_owned());
        }
        let folder = search::windows_display_path(&folder);
        self.set("searchFolder", folder.to_str().ok_or("Search folder cannot be represented as text")?)?;
        self.folder = Some(folder.clone());
        self.results.clear();
        Ok(folder)
    }

    pub fn set_index(&mut self, enabled: bool) -> Result<(), String> {
        self.set("searchIndex", if enabled { "true" } else { "false" })?;
        self.use_index = enabled;
        self.results.clear();
        if !enabled {
            self.everything.stop();
        }
        Ok(())
    }

    pub fn find(&mut self, query: &str) -> Result<search::Search, String> {
        self.results.clear();
        let folder = self.folder.as_deref().ok_or("Choose a search folder first")?;
        let indexed = if self.use_index {
            self.everything.find(folder, query).ok().flatten()
        } else {
            None
        };
        let result = match indexed {
            Some(result) => result,
            None => search::find(folder, query)?,
        };
        self.results.extend(result.paths().cloned());
        Ok(result)
    }

    pub fn find_inbox(&mut self, roots: &[PathBuf], all: bool, query: &str) -> Result<search::Search, String> {
        if self.use_index {
            if let Ok(Some(result)) = self.everything.find_in_roots(roots, all, query) {
                return Ok(result);
            }
        }
        search::find_roots(roots, query)
    }

    pub fn select(&self, path: &Path) -> Result<PathBuf, String> {
        if !self.results.contains(path) {
            return Err("Search for this item again".to_owned());
        }
        let root = self.folder.as_deref().ok_or("Choose a search folder first")?;
        search::validate(root, path).ok_or_else(|| "Search result is unavailable".to_owned())
    }

    pub fn stop(&mut self) {
        self.everything.stop();
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.db.execute(
            "INSERT INTO local_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        ).map_err(db_error)?;
        Ok(())
    }
}

fn lookup(db: &Connection, sql: &str, key: &str) -> Result<Option<String>, String> {
    db.query_row(sql, [key], |row| row.get(0)).optional().map_err(db_error)
}

fn db_error(error: rusqlite::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn uses_legacy_preferences_until_replaced_and_authorizes_only_current_results() {
        let id = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let temp = std::env::temp_dir();
        let data = temp.join(format!("locallink-search-preferences-{}-{id}", std::process::id()));
        let legacy_dir = data.join("electron-profile");
        let folder = data.join("chosen");
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::create_dir(&folder).unwrap();
        let file = folder.join("Receive.txt");
        let unauthorized = folder.join("Unrelated.txt");
        fs::write(&file, "").unwrap();
        fs::write(&unauthorized, "").unwrap();
        {
            let legacy = Connection::open(legacy_dir.join("orbit.db")).unwrap();
            legacy.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
                                  INSERT INTO settings VALUES ('search.useIndex', 'false');").unwrap();
            legacy.execute("INSERT INTO settings VALUES ('search.manualFolder', ?1)", [json!(folder).to_string()]).unwrap();
        }

        let mut search = LocalSearch::open(&data, &data.join("cache")).unwrap();
        let mut snapshot = json!({});
        search.add_to_snapshot(&mut snapshot);
        assert_eq!(snapshot["searchFolder"], json!(folder));
        assert_eq!(snapshot["searchIndex"], false);
        let result = search.find("receive").unwrap();
        assert_eq!(result.paths().count(), 1);
        let found = result.paths().next().unwrap();
        assert_eq!(search.select(found).unwrap(), file.canonicalize().unwrap());
        assert!(search.select(&unauthorized.canonicalize().unwrap()).is_err());
        search.set_index(true).unwrap();
        assert!(search.select(found).is_err());
        drop(search);

        let reopened = LocalSearch::open(&data, &data.join("cache")).unwrap();
        reopened.add_to_snapshot(&mut snapshot);
        assert_eq!(snapshot["searchIndex"], true);
        drop(reopened);
        if data.parent() == Some(temp.as_path()) {
            fs::remove_dir_all(data).unwrap();
        }
    }
}
