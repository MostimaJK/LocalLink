use rusqlite::{backup::Backup, Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub const PROFILE: &str = "electron-profile";

pub fn capture(
    source: &Path,
    data_dir: &Path,
    verify_certificate: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Value, String> {
    let source = io(source.canonicalize())?;
    let data_dir = io(data_dir.canonicalize())?;
    let destination = data_dir.join(PROFILE);
    if destination.exists() {
        return Err("An Electron profile has already been imported".to_owned());
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(display)?.as_nanos();
    let stage = data_dir.join(format!("profile-import-{}-{stamp}", std::process::id()));
    io(fs::create_dir(&stage))?;
    let result = (|| {
        let database = source.join("orbit.db");
        if !checked_metadata(&database)?.is_file() {
            return Err("This folder does not contain an Electron profile".to_owned());
        }
        let transfers = snapshot(&database, &stage.join("orbit.db"))?;
        for file in ["config.json", crate::identity::FILE_NAME] {
            let entry = source.join(file);
            if entry.exists() {
                if !checked_metadata(&entry)?.is_file() {
                    return Err("The Electron profile contains an invalid configuration file".to_owned());
                }
                let bytes = io(fs::read(&entry))?;
                serde_json::from_slice::<Value>(&bytes).map_err(display)?;
                io(fs::write(stage.join(file), bytes))?;
            }
        }
        verify_certificate(&stage)?;
        for folder in ["avatars", "locallink-outbox"] {
            let original = source.join(folder);
            if original.exists() {
                copy(&original, &stage.join(folder))?;
            }
        }
        io(fs::write(
            stage.join("source.json"),
            serde_json::to_vec(&json!({ "source": source })).map_err(display)?,
        ))?;
        io(fs::rename(&stage, &destination))?;
        Ok(json!({ "transfers": transfers, "restartRequired": true }))
    })();
    if stage.canonicalize().ok().and_then(|path| path.parent().map(Path::to_path_buf)) == Some(data_dir) {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

fn checked_metadata(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = io(fs::symlink_metadata(path))?;
    if metadata.file_attributes() & 0x400 != 0 {
        return Err("The Electron profile contains a linked file or folder".to_owned());
    }
    Ok(metadata)
}

fn copy(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata = checked_metadata(source)?;
    if metadata.is_dir() {
        io(fs::create_dir(destination))?;
        for entry in io(fs::read_dir(source))? {
            let entry = io(entry)?;
            copy(&entry.path(), &destination.join(entry.file_name()))?;
        }
    } else if metadata.is_file() {
        io(fs::copy(source, destination))?;
    } else {
        return Err("The Electron profile contains an unsupported file".to_owned());
    }
    Ok(())
}

fn snapshot(source: &Path, destination: &Path) -> Result<u64, String> {
    let source =
        Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(display)?;
    let mut destination = Connection::open(destination).map_err(display)?;
    let backup = Backup::new(&source, &mut destination).map_err(display)?;
    backup.run_to_completion(64, Duration::from_millis(10), None).map_err(display)?;
    drop(backup);
    let result: String = destination.query_row("PRAGMA quick_check", [], |row| row.get(0)).map_err(display)?;
    if result != "ok" {
        return Err("The copied database did not pass its integrity check".to_owned());
    }
    for query in [
        "SELECT username FROM users LIMIT 1",
        "SELECT key, value FROM settings LIMIT 1",
        "SELECT id, peerId, startedAt, name, status, direction, payload FROM locallink_transfers LIMIT 1",
    ] {
        destination.prepare(query).map_err(display)?;
    }
    let (valid, total): (u64, u64) = destination
        .query_row("SELECT count(CASE WHEN json_valid(payload) THEN 1 END), count(*) FROM locallink_transfers", [], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(display)?;
    if valid != total {
        return Err("The Electron profile contains an invalid transfer record".to_owned());
    }
    Ok(valid)
}

fn io<T>(result: std::io::Result<T>) -> Result<T, String> {
    result.map_err(display)
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::{capture, Connection, PROFILE};
    use std::{fs, time::{SystemTime, UNIX_EPOCH}};

    #[test]
    fn captures_wal_state_and_preserves_source_on_failure_and_success() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("locallink-rust-profile-{}-{stamp}", std::process::id()));
        let source = root.join("Electron");
        let target = root.join("Tauri");
        fs::create_dir_all(source.join("avatars")).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(source.join("avatars").join("fixture.png"), b"avatar").unwrap();
        let connection = Connection::open(source.join("orbit.db")).unwrap();
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE users(username TEXT);
             CREATE TABLE settings(key TEXT, value TEXT);
             CREATE TABLE locallink_transfers(id TEXT PRIMARY KEY, peerId TEXT, startedAt INTEGER, name TEXT, status TEXT, direction TEXT, payload TEXT);
             INSERT INTO locallink_transfers VALUES ('fixture', 'localsend:fixture', 1, 'test.txt', 'delivered', 'outgoing', '{}');",
        ).unwrap();
        let rejected = capture(&source, &target, |_| Err("certificate rejected".to_owned()));
        assert_eq!(rejected.unwrap_err(), "certificate rejected");
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);

        assert_eq!(capture(&source, &target, |_| Ok(())).unwrap()["transfers"], 1);
        assert_eq!(fs::read(target.join(PROFILE).join("avatars").join("fixture.png")).unwrap(), b"avatar");
        let original: u64 = connection.query_row("SELECT count(*) FROM locallink_transfers", [], |row| row.get(0)).unwrap();
        assert_eq!(original, 1);
        assert!(capture(&source, &target, |_| Ok(())).is_err());
        drop(connection);
        if root.canonicalize().unwrap().parent() == Some(std::env::temp_dir().canonicalize().unwrap().as_path()) {
            fs::remove_dir_all(root).unwrap();
        }
    }
}
