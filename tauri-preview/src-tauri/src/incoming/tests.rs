use super::*;
use crate::{file_send, selection::TransferFile};
use localsend::http::client::{v2::UploadFraming, ClientError, LsHttpClientV2};
use localsend::model::discovery::ProtocolType;
use std::{fs, net::Ipv4Addr};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let temp = std::env::temp_dir().join(format!("locallink-native-receive-{}", Uuid::new_v4()));
        fs::create_dir(&temp).unwrap();
        Self(temp)
    }

    fn identity(&self, name: &str) -> Identity {
        let path = self.0.join(name);
        fs::create_dir(&path).unwrap();
        Identity::open(&path).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path()) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn info(fingerprint: &str) -> Value {
    json!({
        "alias": "Rust receiver fixture", "version": "2.2", "deviceType": "desktop",
        "deviceModel": "win32", "fingerprint": fingerprint, "port": 53317, "protocol": "https",
        "locallink": { "streamDigest": 1 },
    })
}

async fn next_offer(receiver: &Receiver) -> Value {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(offer) = receiver.offers().pop() {
                return offer;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("receiver did not report an offer")
}

#[tokio::test]
async fn native_receiver_checks_stream_digest_and_never_overwrites_existing_files() {
    let fixture = Fixture::new();
    let server = fixture.identity("server");
    let fingerprint = server.fingerprint().unwrap();
    let receive_path = fixture.0.join("inbox");
    let receiver = Receiver::new(receive_path.clone(), info(&fingerprint), &fixture.0.join("preview.sqlite")).unwrap();
    fs::create_dir(receive_path.join("资料")).unwrap();
    fs::write(receive_path.join("资料/file.bin"), "original").unwrap();
    let listener = receiver.listen(0, &server).await.unwrap();

    let client = fixture.identity("client");
    let sender = client.fingerprint().unwrap();
    let target = serde_json::from_value(json!({
        "ip": Ipv4Addr::LOCALHOST, "port": listener.port(), "fingerprint": fingerprint,
        "streamDigest": true, "receipts": true,
    })).unwrap();
    let source = fixture.0.join("source.bin");
    let contents: Vec<_> = (0..(1024 * 1024 + 17)).map(|n| (n % 231) as u8).collect();
    fs::write(&source, &contents).unwrap();
    let files = vec![TransferFile { path: source, name: "资料/file.bin".to_owned() }];
    let batch = Arc::new(file_send::Batch::new("receiver", files, &target));
    let send = tokio::spawn(file_send::send(batch, client, target, info(&sender), None));
    let offered = next_offer(&receiver).await;
    assert_eq!(offered["authenticatedPeerId"], format!("localsend:{sender}"));
    assert_eq!(offered["files"][0]["name"], "资料/file.bin");
    assert!(receiver.decide(serde_json::from_value(offered["id"].clone()).unwrap(), true));
    send.await.unwrap().unwrap();
    assert_eq!(fs::read_to_string(receive_path.join("资料/file.bin")).unwrap(), "original");
    assert_eq!(fs::read(receive_path.join("资料/file (1).bin")).unwrap(), contents);
    assert!(!receive_path.join("资料/.locallink-partials").exists());
    let records = receiver.records();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].status, "received");
    assert!(records[0].disk_identity.is_some());
    let receipt = Uuid::parse_str(records[0].receipt_id.as_ref().unwrap()).unwrap();
    listener.stop().await;
    drop(receiver);

    let receiver = Receiver::new(receive_path.clone(), info(&fingerprint), &fixture.0.join("preview.sqlite")).unwrap();
    let listener = receiver.listen(0, &Identity::load(&fixture.0.join("server")).unwrap()).await.unwrap();
    let client = Identity::load(&fixture.0.join("client")).unwrap();
    let http = LsHttpClientV2::for_file_transfer(&client.private, &client.cert, fingerprint.clone(), None).unwrap();
    let ids = [receipt];
    let confirmed = http.locallink_receipts("127.0.0.1", listener.port(), &ids, CancellationToken::new()).await.unwrap();
    assert_eq!(confirmed, ids);
    let stranger = fixture.identity("stranger");
    let http_stranger = LsHttpClientV2::for_file_transfer(&stranger.private, &stranger.cert, fingerprint, None).unwrap();
    assert!(http_stranger.locallink_receipts("127.0.0.1", listener.port(), &ids, CancellationToken::new()).await.unwrap().is_empty());
    fs::remove_file(receive_path.join("资料/file (1).bin")).unwrap();
    assert!(http.locallink_receipts("127.0.0.1", listener.port(), &ids, CancellationToken::new()).await.unwrap().is_empty());
    listener.stop().await;
}

#[tokio::test]
#[ignore = "requires the legacy test peer and its npm dependencies"]
async fn legacy_locallink_sender_can_upload_to_the_rust_receiver() {
    let fixture = Fixture::new();
    let server = fixture.identity("server");
    let fingerprint = server.fingerprint().unwrap();
    let inbox = fixture.0.join("inbox");
    let receiver = Receiver::new(inbox.clone(), info(&fingerprint), &fixture.0.join("preview.sqlite")).unwrap();
    let listener = receiver.listen(0, &server).await.unwrap();
    let source = fixture.0.join("資料.txt");
    let contents = "LocalLink legacy sender fixture".as_bytes().repeat(130_000);
    fs::write(&source, &contents).unwrap();
    let mut legacy = crate::transport_fixture::LegacyPeer::send(listener.port(), &source);
    let sender = legacy.next().await;
    let offer = next_offer(&receiver).await;
    assert_eq!(offer["authenticatedPeerId"], format!("localsend:{}", sender["fingerprint"].as_str().unwrap()));
    assert!(receiver.decide(serde_json::from_value(offer["id"].clone()).unwrap(), true));
    assert_eq!(legacy.next().await["sent"], "delivered");
    assert_eq!(fs::read(inbox.join("資料.txt")).unwrap(), contents);
    listener.stop().await;
}

#[tokio::test]
#[ignore = "requires the legacy test peer"]
async fn desktop_boot_uses_rust_for_pairing_trusted_text_and_file_receives() {
    let fixture = Fixture::new();
    let data = fixture.0.join("profile");
    let (peer_tx, mut peers) = tokio::sync::mpsc::channel(16);
    let (receiver, listener) = crate::receive_boot::start(&data, peer_tx).await.unwrap();

    let registered = receiver.announcement();
    assert_eq!(registered["port"], listener.port());
    let mut legacy = crate::transport_fixture::LegacyPeer::control(listener.port());
    let sender = legacy.next().await;
    let peer_id = format!("localsend:{}", sender["fingerprint"].as_str().unwrap());
    let pair = next_offer(&receiver).await;
    assert_eq!(pair["kind"], "pair");
    assert_eq!(pair["peerId"], peer_id);
    assert!(receiver.pause().is_err());
    let observed = tokio::time::timeout(Duration::from_secs(5), peers.recv()).await.unwrap().unwrap();
    let directory = crate::peers::Peers::new(registered["fingerprint"].as_str().unwrap().to_owned());
    assert_eq!(directory.observe(observed, false).as_deref(), Some(peer_id.as_str()));
    assert!(receiver.decide(serde_json::from_value(pair["id"].clone()).unwrap(), true));
    assert_eq!(legacy.next().await["paired"], true);

    assert!(directory.snapshot(&receiver).unwrap().iter().any(|entry| {
        entry["userId"] == peer_id && entry["trust"]["paired"] == true
    }));
    legacy.text("跨版本首次接收");
    let receipt = next_offer(&receiver).await;
    assert_eq!(receipt["mayRemember"], true);
    assert!(receiver.decide_receipt(serde_json::from_value(receipt["id"].clone()).unwrap(), true, true).unwrap());
    assert_eq!(legacy.next().await["text"], "delivered");
    assert_eq!(receiver.trust(&peer_id).unwrap()["autoReceive"], true);
    let text = "跨版本自动接收文字";
    legacy.text(text);
    assert_eq!(legacy.next().await["text"], "delivered");
    assert!(receiver.offers().is_empty());
    assert!(receiver.history().unwrap().iter().any(|record| {
        record["peerId"] == peer_id && record["kind"] == "text" && record["text"] == text
    }));

    let file = fixture.0.join("收到.txt");
    let contents = "LocalLink native receiver desktop fixture";
    fs::write(&file, contents).unwrap();
    let mut sending = crate::transport_fixture::LegacyPeer::send(listener.port(), &file);
    let _ = sending.next().await;
    let offer = next_offer(&receiver).await;
    assert_eq!(offer["files"][0]["name"], "收到.txt");
    assert!(receiver.pause().is_err());
    assert!(receiver.decide(serde_json::from_value(offer["id"].clone()).unwrap(), true));
    assert_eq!(sending.next().await["sent"], "delivered");
    assert!(receiver.history().unwrap().iter().any(|record| {
        record["status"] == "received" && record["name"] == "收到.txt"
    }));
    assert_eq!(fs::read_to_string(data.join("Received/收到.txt")).unwrap(), contents);
    let paused = receiver.pause().unwrap();
    drop(paused);
    listener.stop().await;
}

#[test]
fn persists_configured_receive_directory_and_confirmation_threshold() {
    let fixture = Fixture::new();
    let database = fixture.0.join("preview.sqlite");
    let receive = Receiver::new(fixture.0.join("old-inbox"), Value::Null, &database).unwrap();
    assert!(receive.change_directory(std::path::Path::new("relative")).is_err());
    let target = fixture.0.join("新收件");
    assert_eq!(receive.change_directory(&target).unwrap(), target);
    assert_eq!(receive.directory(), target.canonicalize().unwrap());
    receive.save_shell_preference("locallink.largeTransferGB", json!(0.5)).unwrap();
    let peer = "localsend:paired-fixture";
    receive.commit_pair(peer, "Fixture").unwrap();
    receive.change_trust(peer, Some(true), false).unwrap();
    assert_eq!(receive.store.receive_policy(peer, 500_000_001, true).unwrap(), (false, true, Some(0.5)));
    assert_eq!(receive.store.receive_policy(peer, 500_000_000, true).unwrap(), (true, true, None));
    drop(receive);

    let restarted = Receiver::new(fixture.0.join("old-inbox"), Value::Null, &database).unwrap();
    let path = restarted.setting("locallink.receiveDir").unwrap().unwrap();
    assert_eq!(PathBuf::from(path.as_str().unwrap()), target.canonicalize().unwrap());
    assert_eq!(restarted.shell_preferences().unwrap()["locallink.largeTransferGB"], 0.5);
}

#[tokio::test]
async fn native_receiver_rejects_bad_hash_and_retires_cancelled_or_declined_sessions() {
    let fixture = Fixture::new();
    let server = fixture.identity("server");
    let fingerprint = server.fingerprint().unwrap();
    let receive_path = fixture.0.join("inbox");
    let receiver = Receiver::new(receive_path.clone(), info(&fingerprint), &fixture.0.join("preview.sqlite")).unwrap();
    let listener = receiver.listen(0, &server).await.unwrap();
    let port = listener.port();

    let client = fixture.identity("client");
    let sender = client.fingerprint().unwrap();
    let http = Arc::new(LsHttpClientV2::for_file_transfer(&client.private, &client.cert, fingerprint, None).unwrap());
    let proto = ProtocolType::Https;
    let ip = "127.0.0.1";
    for action in ["decline", "corrupt", "cancel"] {
        let request = json!({
            "info": info(&sender),
            "files": { "fixture": { "id": "fixture", "fileName": "file.bin", "size": 3, "sha256": "0".repeat(64) } }
        });
        let prepare_client = http.clone();
        let prepare = tokio::spawn(async move {
            prepare_client.prepare_upload_payload(proto, ip, port, None, &request, None, CancellationToken::new()).await
        });
        let offered = next_offer(&receiver).await;
        assert!(receiver.decide(serde_json::from_value(offered["id"].clone()).unwrap(), action != "decline"));
        let result = prepare.await.unwrap();
        if action == "decline" {
            assert!(matches!(result, Err(ClientError::StatusCode(status)) if status.status == 403));
            continue;
        }
        let prepared = result.unwrap().response.unwrap();
        if action == "cancel" {
            http.cancel(proto, ip, port, &prepared.session_id).await.unwrap();
        } else {
            let result = http.upload_framed(proto, ip, port, None, &prepared.session_id, "fixture", &prepared.files["fixture"],
                "abc".into(), UploadFraming::Fixed(3), CancellationToken::new()).await;
            assert!(matches!(result, Err(ClientError::StatusCode(status)) if status.status == 422));
        }
        assert_eq!(fs::read_dir(&receive_path).unwrap().count(), 0);
        assert!(receiver.offers().is_empty());
    }
    let records = receiver.records();
    assert_eq!(records.iter().map(|entry| entry.status).collect::<Vec<_>>(), ["failed", "cancelled"]);
    listener.stop().await;
}
