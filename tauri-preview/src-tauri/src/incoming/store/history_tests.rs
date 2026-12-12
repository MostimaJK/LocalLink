use super::Store;
use crate::file_send::{Batch, Target};
use rusqlite::Connection;
use serde_json::{json, to_value};
use std::{fs, path::PathBuf};
use uuid::Uuid;

const PEER: &str = "localsend:fixture";

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("locallink-native-history-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn imports_legacy_wal_settings_and_history_then_keeps_deleted_rows_deleted() {
    let fixture = Fixture::new();
    let source = fixture.0.join("old");
    let target = fixture.0.join("new");
    fs::create_dir(&source).unwrap();
    fs::create_dir(&target).unwrap();
    let original = Connection::open(source.join("orbit.db")).unwrap();
    original.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE users(userId TEXT PRIMARY KEY, username TEXT);
         CREATE TABLE friends(userId TEXT PRIMARY KEY, username TEXT);
         CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
         CREATE TABLE locallink_transfers(
             id TEXT PRIMARY KEY, peerId TEXT, startedAt INTEGER, name TEXT, status TEXT, direction TEXT, payload TEXT);
         INSERT INTO users VALUES ('user', '原版昵称');
         INSERT INTO friends VALUES ('localsend:fixture', '已知设备'), ('localsend:other', '其他账号的设备');
         INSERT INTO settings VALUES ('lastActiveUserId', '\"user\"');
         INSERT INTO settings VALUES ('userChatIds', '{\"user\":[\"localsend:fixture\"]}');
         INSERT INTO settings VALUES ('locallink.device.user.localsend:fixture', '{\"alias\":\"旧备注\",\"favorite\":true,\"type\":\"laptop\"}');
         INSERT INTO settings VALUES ('settings', '{\"theme\":\"light\",\"newUI\":true}');
         INSERT INTO settings VALUES ('locallink.language', '\"zh-Hans\"');
         INSERT INTO settings VALUES ('locallink.trust.localsend:fixture', '{\"paired\":true,\"autoReceive\":true}');
         INSERT INTO locallink_transfers VALUES
             ('empty-receipt', 'localsend:fixture', 10, '接收.txt', 'received', 'incoming',
                '{\"authenticated\":true,\"receiptId\":\"legacy-receipt\"}'),
             ('interrupted', 'localsend:fixture', 20, '发送.txt', 'receiving', 'outgoing', '{}'),
             ('separate', 'localsend:other', 20, '其他.txt', 'delivered', 'outgoing', '{}');"
    ).unwrap();
    crate::profile::capture(&source, &target, |_| Ok(())).unwrap();

    let database = target.join("preview.sqlite");
    let store = Store::open(&database).unwrap();
    assert_eq!(store.alias().unwrap().as_deref(), Some("原版昵称"));
    assert_eq!(store.shell_preferences().unwrap()["settings"]["newUI"], true);
    assert_eq!(store.shell_preferences().unwrap()["locallink.language"], "zh-Hans");
    assert!(store.save_shell_preference("locallink.trust.localsend:fixture", json!({})).is_err());
    store.save_shell_preference("settings", json!({ "theme": "dark", "newUI": false })).unwrap();
    assert_eq!(store.trust_for(PEER).unwrap()["autoReceive"], true);
    let older = store.device_directory(&[]).unwrap();
    assert_eq!(older.len(), 1);
    assert_eq!(older[0]["nearby"], false);
    assert_eq!(older[0]["metadata"]["alias"], "旧备注");
    assert_eq!(older[0]["metadata"]["favorite"], true);
    assert_eq!(older[0]["metadata"]["type"], "laptop");
    assert_eq!(store.search_device_files("接收").unwrap(), [PEER]);
    assert!(store.edit_device(PEER, json!({ "alias": "invalid\n" })).is_err());
    assert!(store.edit_device(PEER, json!({ "trust": { "paired": false } })).is_err());
    let live = store.device_directory(&[json!({
        "userId": PEER, "username": "当前广播名", "nearby": true, "ip": "192.168.1.10",
        "deviceType": "desktop", "localLinkClient": true,
    })]).unwrap();
    assert_eq!(live[0]["nearby"], true);
    assert_eq!(live[0]["metadata"]["alias"], "旧备注");
    store.edit_device(PEER, json!({ "alias": "新备注", "favorite": false })).unwrap();
    assert!(store.history().unwrap().iter().any(|row| {
        row["id"] == "interrupted" && row["legacy"] == true && row["status"] == "failed"
    }));
    assert!(store.retry_source("interrupted").is_err());

    let conversation = store.conversation(PEER, "", 1).unwrap();
    assert_eq!(conversation["records"].as_array().unwrap().len(), 1);
    assert_eq!(conversation["records"][0]["id"], "empty-receipt");
    assert_eq!(conversation["more"], false);
    assert_eq!(store.conversation(PEER, "发送", 0).unwrap()["records"][0]["id"], "interrupted");
    assert!(store.transfer_path("interrupted").is_err());
    let all = store.device_history(json!({ "peerId": PEER })).unwrap();
    assert_eq!(all, json!({ "total": 2, "incoming": 1, "outgoing": 1 }));
    let rejected = store.device_history(json!({ "peerId": PEER, "from": 10, "to": 20, "expected": all })).unwrap();
    assert_eq!(rejected, json!({ "total": 1, "incoming": 1, "outgoing": 0, "changed": true, "deleted": 0 }));
    let expected = store.device_history(json!({ "peerId": PEER, "from": 10, "to": 20 })).unwrap();
    let result = store.device_history(json!({ "peerId": PEER, "from": 10, "to": 20, "expected": expected })).unwrap();
    assert_eq!(result["deleted"], 1);
    assert_eq!(result["changed"], false);
    assert_eq!(store.current.lock().unwrap().query_row("SELECT count(*) FROM receipts", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    drop(store);

    let reopened = Store::open(&database).unwrap();
    assert_eq!(reopened.shell_preferences().unwrap()["settings"]["theme"], "dark");
    let known = reopened.device_directory(&[]).unwrap();
    assert_eq!(known[0]["username"], "当前广播名");
    assert_eq!(known[0]["metadata"]["alias"], "新备注");
    assert_eq!(known[0]["metadata"]["favorite"], false);
    assert_eq!(known[0]["nearby"], false);
    assert_eq!(known[0]["ip"], "");
    assert_eq!(known[0]["trust"]["paired"], true);
    let original_settings: String = original.query_row("SELECT value FROM settings WHERE key = 'settings'", [], |row| row.get(0)).unwrap();
    assert!(original_settings.contains("\"light\""));
    assert_eq!(reopened.device_history(json!({ "peerId": PEER })).unwrap()["total"], 1);
    assert_eq!(reopened.device_history(json!({ "peerId": "localsend:other" })).unwrap()["total"], 1);
    assert_eq!(original.query_row("SELECT count(*) FROM locallink_transfers", [], |row| row.get::<_, i64>(0)).unwrap(), 3);
}

#[test]
fn can_retry_a_native_text_record_after_restarting() {
    let fixture = Fixture::new();
    let database = fixture.0.join("preview.sqlite");
    let store = Store::open(&database).unwrap();
    let target: Target = serde_json::from_value(json!({
        "ip": "127.0.0.1", "port": 53317, "fingerprint": "fixture"
    })).unwrap();
    let batch = Batch::text(PEER, "重新发送".to_owned(), &target);
    batch.finish(Some("disconnected"));
    let rows = batch.snapshot();
    let id = to_value(&rows[0]).unwrap()["id"].as_str().unwrap().to_owned();
    store.save_outgoing(&rows).unwrap();
    drop(store);

    let store = Store::open(&database).unwrap();
    let retry = store.retry_source(&id).unwrap();
    assert_eq!(retry["peerId"], PEER);
    assert_eq!(retry["text"], "重新发送");
}
