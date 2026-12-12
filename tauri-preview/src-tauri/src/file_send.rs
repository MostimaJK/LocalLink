use crate::{identity::Identity, selection::TransferFile};
use bytes::Bytes;
use futures_util::stream;
use http_body::Frame;
use http_body_util::StreamBody;
use indexmap::IndexMap;
use localsend::{
    http::client::{v2::{LocalLinkControl, UploadFraming}, ClientError, LsHttpClientV2},
    model::{discovery::ProtocolType, transfer::FileDto},
    reqwest::{header::{HeaderMap, HeaderValue}, Body},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read},
    net::IpAddr,
    os::windows::{fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use windows_sys::Win32::{Foundation::FILETIME, Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION}};

const BUFFER: usize = 256 * 1024;
const MAX_BYTES: u64 = (1_u64 << 53) - 1;
const MAX_MANIFEST: usize = 32 * 1024 * 1024;
const TRANSFER_IDLE: Duration = Duration::from_secs(120);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub ip: IpAddr,
    pub port: u16,
    pub fingerprint: String,
    #[serde(default)]
    pub alias: String,
    pub local_address: Option<IpAddr>,
    pub route_label: Option<String>,
    #[serde(default)]
    pub stream_digest: bool,
    #[serde(default)]
    pub receipts: bool,
    #[serde(default)]
    pub messages: bool,
}

impl Target {
    pub fn client(&self, identity: &Identity) -> Result<LsHttpClientV2, String> {
        let fingerprint = self.fingerprint.replace(':', "").to_ascii_lowercase();
        if fingerprint.len() != 64 || !fingerprint.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Invalid receiver certificate fingerprint".to_owned());
        }
        LsHttpClientV2::for_file_transfer(&identity.private, &identity.cert, fingerprint, self.local_address).map_err(display)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    id: Uuid,
    batch_id: Uuid,
    batch_count: usize,
    peer_id: String,
    direction: &'static str,
    name: String,
    path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    started_at: u64,
    status: &'static str,
    size: u64,
    bytes: u64,
    rate: u64,
    route_label: Option<String>,
    error: Option<String>,
    disk_identity: Option<String>,
    receipt_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousReceipt {
    receipt_id: Uuid,
    disk_identity: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileOffer {
    #[serde(flatten)]
    file: FileDto,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    stream_digest: bool,
}

#[derive(Serialize)]
struct UploadManifest<'a> {
    info: Value,
    files: &'a IndexMap<String, FileOffer>,
}

pub struct Batch {
    records: Mutex<Vec<Record>>,
    stop: CancellationToken,
}

impl Batch {
    pub fn new(peer_id: &str, files: Vec<TransferFile>, target: &Target) -> Self {
        let batch_id = Uuid::new_v4();
        let batch_count = files.len();
        let start = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        let records = files.into_iter().enumerate().map(|(index, file)| {
            let id = Uuid::new_v4();
            Record {
                id, batch_id, batch_count, peer_id: peer_id.to_owned(), direction: "outgoing",
                name: file.name, path: Some(file.path), kind: None, text: None, started_at: start + index as u64,
                status: "queued", size: 0, bytes: 0, rate: 0, route_label: target.route_label.clone(), error: None,
                disk_identity: None, receipt_id: id,
            }
        }).collect();
        Self { records: Mutex::new(records), stop: CancellationToken::new() }
    }

    pub fn authorized_file(peer_id: &str, file: TransferFile, target: &Target, stamp: String) -> Self {
        let batch = Self::new(peer_id, vec![file], target);
        batch.update(0, |record| record.disk_identity = Some(stamp));
        batch
    }

    pub fn text(peer_id: &str, text: String, target: &Target) -> Self {
        let id = Uuid::new_v4();
        let size = text.len() as u64;
        let start = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        Self {
            records: Mutex::new(vec![Record {
                id, batch_id: id, batch_count: 1, peer_id: peer_id.to_owned(), direction: "outgoing",
                name: "Message".to_owned(), path: None, kind: Some("text"), text: Some(text),
                started_at: start, status: "awaiting", size, bytes: 0, rate: 0,
                route_label: target.route_label.clone(), error: None, disk_identity: None, receipt_id: id,
            }]),
            stop: CancellationToken::new(),
        }
    }

    pub fn control() -> Self {
        Self { records: Mutex::new(Vec::new()), stop: CancellationToken::new() }
    }

    pub fn contains(&self, id: Uuid) -> bool {
        self.records.lock().is_ok_and(|records| records.iter().any(|record| record.id == id))
    }

    pub fn cancel(&self) {
        self.stop.cancel();
    }

    pub fn snapshot(&self) -> Vec<Record> {
        self.records.lock().map(|records| records.clone()).unwrap_or_default()
    }

    pub fn finish(&self, error: Option<&str>) {
        if let Ok(mut records) = self.records.lock() {
            for record in records.iter_mut().filter(|record| !matches!(record.status, "delivered" | "failed")) {
                record.status = if self.stop.is_cancelled() { "cancelled" } else { "failed" };
                record.error = Some(error.unwrap_or("The transfer ended before the file was delivered").to_owned());
            }
        }
    }

    fn update(&self, index: usize, change: impl FnOnce(&mut Record)) {
        if let Ok(mut records) = self.records.lock() {
            change(&mut records[index]);
        }
    }
}

pub async fn send(
    batch: std::sync::Arc<Batch>, identity: Identity, target: Target, info: Value, previous: Option<PreviousReceipt>,
) -> Result<(), String> {
    check_identity(&identity, &info)?;
    let client = target.client(&identity)?;
    let ip = target.ip.to_string();
    let mut files = batch.snapshot();
    let single_file = files.len() == 1;
    let mut total = 0_u64;
    let mut manifest = IndexMap::with_capacity(files.len());
    for (index, record) in files.iter_mut().enumerate() {
        if batch.stop.is_cancelled() {
            return Err("Cancelled".to_owned());
        }
        if !valid_relative(&record.name) {
            return Err("File selection contains an unsupported name".to_owned());
        }
        let path = record.path.clone().ok_or("Missing transfer file")?;
        let (reader, size, stamp) = tokio::task::spawn_blocking(move || {
            let reader = open(&path)?;
            let size = reader.metadata()?.len();
            let stamp = disk_identity(&reader, size);
            Ok::<_, io::Error>((reader, size, stamp))
        }).await.map_err(display)?.map_err(display)?;
        if record.disk_identity.is_some() && record.disk_identity != stamp {
            return Err("Authorized file changed before transfer".to_owned());
        }
        total = total.checked_add(size).filter(|bytes| *bytes <= MAX_BYTES).ok_or("File selection exceeds transfer limit")?;
        record.disk_identity = stamp.clone();
        batch.update(index, |record| {
            record.status = "preparing";
            record.size = size;
            record.disk_identity = stamp.clone();
        });
        if let Some(previous) = previous.as_ref().filter(|old| target.receipts && single_file &&
            stamp.as_deref() == Some(old.disk_identity.as_str()))
        {
            let ids = [previous.receipt_id];
            let confirmed = tokio::time::timeout(TRANSFER_IDLE, client.locallink_receipts(&ip, target.port, &ids, batch.stop.clone()))
                .await.map_err(|_| "Receiver did not respond to the receipt query")?.map_err(transfer_error)?;
            if confirmed.contains(&previous.receipt_id) {
                batch.update(index, |record| {
                    record.receipt_id = previous.receipt_id;
                    record.status = "delivered";
                    record.bytes = size;
                });
                return Ok(());
            }
        }

        let sha256 = if target.stream_digest {
            None
        } else {
            let cancel = batch.stop.clone();
            Some(tokio::task::spawn_blocking(move || hash_file(reader, size, &cancel)).await.map_err(display)??)
        };
        let id = record.id.to_string();
        manifest.insert(id.clone(), FileOffer {
            file: FileDto { id, file_name: record.name.clone(), size, file_type: mime(&record.name).to_owned(), sha256, preview: None, metadata: None },
            stream_digest: target.stream_digest,
        });
    }
    let request = UploadManifest { info, files: &manifest };
    if serde_json::to_vec(&request).map_err(display)?.len() > MAX_MANIFEST {
        return Err("File list too large".to_owned());
    }
    for index in 0..files.len() {
        batch.update(index, |record| record.status = "awaiting");
    }
    let prepared = tokio::time::timeout(TRANSFER_IDLE,
        client.prepare_upload_payload(ProtocolType::Https, &ip, target.port, None, &request, None, batch.stop.clone()))
        .await.map_err(|_| "Receiver did not respond to the transfer request")?.map_err(transfer_error)?;
    let session = prepared.response.ok_or("Receiver did not create a file transfer session")?;

    let result = async {
        for (index, file) in files.into_iter().enumerate() {
            let id = file.id.to_string();
            let Some(token) = session.files.get(&id) else {
                batch.update(index, |record| {
                    record.status = "failed";
                    record.error = Some("Receiver did not accept this file".to_owned());
                });
                continue;
            };
            let metadata = &manifest[&id].file;
            let source = file.path.ok_or("Missing transfer file")?;
            let reader = tokio::task::spawn_blocking(move || open(&source)).await.map_err(display)?.map_err(display)?;
            let reopened_size = reader.metadata().map_err(display)?.len();
            if reopened_size != metadata.size || (file.disk_identity.is_some() && disk_identity(&reader, reopened_size) != file.disk_identity) {
                return Err("The selected file changed during transfer".to_owned());
            }
            batch.update(index, |record| record.status = "transferring");
            let progress = batch.clone();
            let started = Instant::now();
            let mut last_report = started;
            let size = metadata.size;
            let (progress_tx, progress_rx) = tokio::sync::watch::channel(0);
            let body = body(reader, size, metadata.sha256.clone(), move |bytes| {
                progress_tx.send_replace(bytes);
                if last_report.elapsed() >= Duration::from_millis(250) || bytes == size {
                    last_report = Instant::now();
                    progress.update(index, |record| {
                        record.bytes = bytes;
                        record.rate = ((bytes as u128 * 1000) / started.elapsed().as_millis().max(1)) as u64;
                        if bytes == record.size { record.status = "confirming"; }
                    });
                }
            });
            let framing = if target.stream_digest { UploadFraming::LocalLinkDigest } else { UploadFraming::Fixed(metadata.size) };
            let upload = client.upload_framed(ProtocolType::Https, &ip, target.port, None, &session.session_id, &id,
                token, body, framing, batch.stop.clone());
            tokio::select! {
                result = upload => result.map_err(transfer_error)?,
                _ = idle_timeout(progress_rx) => return Err("Transfer timed out".to_owned()),
            }
            batch.update(index, |record| {
                record.status = "delivered";
                record.bytes = record.size;
            });
        }
        Ok(())
    }.await;

    if result.is_err() {
        let _ = tokio::time::timeout(Duration::from_secs(3), client.cancel(ProtocolType::Https, &ip, target.port, &session.session_id)).await;
    }
    result
}

pub async fn send_message(batch: &Batch, identity: Identity, target: Target, info: Value) -> Result<(), String> {
    check_identity(&identity, &info)?;
    let record = batch.snapshot().into_iter().next().ok_or("Missing message")?;
    let text = record.text.ok_or("Missing message")?;
    let client = target.client(&identity)?;
    let delivered = tokio::time::timeout(TRANSFER_IDLE, client.locallink_control(
        LocalLinkControl::Message, &target.ip.to_string(), target.port,
        &json!({ "info": info, "text": text }), batch.stop.clone(),
    )).await.map_err(|_| "Receiver did not respond to the message")?.map_err(transfer_error)?;
    if !delivered {
        return Err("Message was not acknowledged".to_owned());
    }
    batch.update(0, |record| {
        record.status = "delivered";
        record.bytes = record.size;
    });
    Ok(())
}

pub async fn request_pair(batch: &Batch, identity: Identity, target: &Target, info: Value) -> Result<(), String> {
    check_identity(&identity, &info)?;
    let client = target.client(&identity)?;
    let paired = tokio::time::timeout(Duration::from_secs(95), client.locallink_control(
        LocalLinkControl::Pair, &target.ip.to_string(), target.port,
        &json!({ "info": info }), batch.stop.clone(),
    )).await.map_err(|_| "The other device did not respond to pairing")?.map_err(transfer_error)?;
    if !paired {
        return Err("The other device did not approve pairing".to_owned());
    }
    Ok(())
}

fn check_identity(identity: &Identity, info: &Value) -> Result<(), String> {
    if info["fingerprint"].as_str() != Some(identity.fingerprint()?.as_str()) {
        return Err("The transfer service is using a different device identity".to_owned());
    }
    Ok(())
}

async fn idle_timeout(mut progress: tokio::sync::watch::Receiver<u64>) {
    loop {
        match tokio::time::timeout(TRANSFER_IDLE, progress.changed()).await {
            Ok(Ok(())) => continue,
            Ok(Err(_)) => tokio::time::sleep(TRANSFER_IDLE).await,
            Err(_) => {}
        }
        return;
    }
}

fn body(file: File, size: u64, expected: Option<String>, progress: impl FnMut(u64) + Send + Sync + 'static) -> Body {
    let state = (tokio::fs::File::from_std(file), 0_u64, Sha256::new(), expected, false, progress);
    let frames = stream::unfold(state, move |(mut file, sent, mut hash, expected, done, mut progress)| async move {
        if done { return None; }
        if sent == size {
            let Some(_) = expected else {
                let digest = format!("{:x}", hash.clone().finalize());
                let mut headers = HeaderMap::new();
                headers.insert("x-locallink-sha256", HeaderValue::from_str(&digest).expect("SHA-256 hex"));
                return Some((Ok::<_, io::Error>(Frame::trailers(headers)), (file, sent, hash, expected, true, progress)));
            };
            return None;
        }
        let length = (size - sent).min(BUFFER as u64) as usize;
        let mut buffer = vec![0; length];
        let data = async {
            file.read_exact(&mut buffer).await?;
            hash.update(&buffer);
            let total = sent + length as u64;
            if total == size && expected.as_ref().is_some_and(|expected| format!("{:x}", hash.clone().finalize()) != *expected) {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "The selected file changed during transfer"));
            }
            progress(total);
            Ok::<_, io::Error>(Frame::data(Bytes::from(buffer)))
        }.await;
        let done = data.is_err();
        Some((data, (file, sent + length as u64, hash, expected, done, progress)))
    });
    Body::wrap(StreamBody::new(frames))
}

pub(crate) fn disk_identity(file: &File, size: u64) -> Option<String> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the File owns a live Windows handle and info is a writable output struct.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    let inode = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if inode == 0 { return None; }
    Some(format!("{}:{inode}:{}:{size}:{}", info.dwVolumeSerialNumber,
        filetime_ns(info.ftCreationTime), filetime_ns(info.ftLastWriteTime)))
}

fn filetime_ns(time: FILETIME) -> i128 {
    const UNIX_EPOCH_TICKS: i128 = 116_444_736_000_000_000;
    let ticks = (i128::from(time.dwHighDateTime) << 32) | i128::from(time.dwLowDateTime);
    (ticks - UNIX_EPOCH_TICKS) * 100
}

pub(crate) fn open(path: &Path) -> io::Result<File> {
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let file = OpenOptions::new().read(true).share_mode(1).custom_flags(OPEN_REPARSE_POINT).open(path)?;
    let metadata = file.metadata()?;
    if metadata.file_attributes() & 0x400 != 0 || !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Choose a regular file"));
    }
    Ok(file)
}

fn hash_file(mut file: File, length: u64, cancel: &CancellationToken) -> Result<String, String> {
    if length > MAX_BYTES {
        return Err("File selection exceeds transfer limit".to_owned());
    }
    let mut buffer = vec![0; BUFFER];
    let mut hash = Sha256::new();
    let mut size = 0_u64;
    loop {
        if cancel.is_cancelled() {
            return Err("Cancelled".to_owned());
        }
        let read = file.read(&mut buffer).map_err(display)?;
        if read == 0 { break; }
        hash.update(&buffer[..read]);
        size += read as u64;
    }
    if size != length {
        return Err("The selected file changed during transfer".to_owned());
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub(crate) fn valid_relative(name: &str) -> bool {
    name.encode_utf16().count() <= 4096 && name.split('/').all(|part| {
        if part.is_empty() || part.encode_utf16().count() > 180 || part.ends_with(['.', ' '])
            || part.eq_ignore_ascii_case(".locallink-partials")
            || part.chars().any(|ch| ch < ' ' || "<>:\"\\|?*".contains(ch))
        {
            return false;
        }
        let stem = part.split('.').next().unwrap_or_default().to_ascii_lowercase();
        !matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            && !stem.strip_prefix("com").or_else(|| stem.strip_prefix("lpt"))
                .is_some_and(|number| number.len() == 1 && matches!(number.as_bytes()[0], b'1'..=b'9'))
    })
}

fn mime(name: &str) -> &'static str {
    match Path::new(name).extension().and_then(|extension| extension.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("txt") => "text/plain",
        Some("pdf") => "application/pdf",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn transfer_error(error: ClientError) -> String {
    if let ClientError::StatusCode(status) = &error {
        let message = match status.status {
            401 => "PIN required or incorrect",
            403 => "Receiver declined the transfer",
            409 => "Receiver is busy",
            422 => "File integrity check failed",
            429 => "Too many attempts",
            507 => "Not enough disk space",
            _ => "LocalSend error",
        };
        return format!("{message} (HTTP {})", status.status);
    }
    display(error)
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport_fixture::LegacyPeer;
    use serde_json::json;
    use std::{fs, net::Ipv4Addr, process::Command, sync::Arc};

    #[tokio::test]
    #[ignore = "requires the legacy test peer and its npm dependencies"]
    async fn streams_locallink_trailers_and_reuses_a_legacy_receipt_for_an_unchanged_file() {
        let mut receiver = LegacyPeer::receive("accept");
        let remote = receiver.next().await;
        let target = Target {
            ip: Ipv4Addr::LOCALHOST.into(), port: remote["port"].as_u64().unwrap() as u16,
            fingerprint: remote["fingerprint"].as_str().unwrap().to_owned(),
            local_address: Some(Ipv4Addr::LOCALHOST.into()), route_label: None,
            stream_digest: true, receipts: true, alias: "Legacy".to_owned(), messages: true,
        };
        let source = receiver.directory.join("source.bin");
        let empty = receiver.directory.join("empty.txt");
        let bytes = vec![73_u8; BUFFER * 2 + 17];
        fs::write(&source, &bytes).unwrap();
        fs::write(&empty, []).unwrap();
        let identity = Identity::open(&receiver.directory).unwrap();
        let info = json!({
            "alias": "Rust transfer fixture", "version": "2.2", "deviceType": "desktop",
            "fingerprint": identity.fingerprint().unwrap(), "port": 53317, "protocol": "https",
            "locallink": { "streamDigest": 1, "receipts": 1 },
        });
        let make_file = || TransferFile { path: source.clone(), name: "资料/source.bin".to_owned() };
        let files = vec![make_file(), TransferFile { path: empty, name: "资料/empty.txt".to_owned() }];
        let batch = Arc::new(Batch::new("legacy-peer", files, &target));
        send(batch.clone(), identity, target.clone(), info.clone(), None).await.unwrap();
        let offer = receiver.next().await;
        assert_eq!(offer["names"], json!(["资料/source.bin", "资料/empty.txt"]));
        let saved = receiver.next().await;
        assert_eq!(saved["authenticated"], true);
        assert_eq!(fs::read(saved["received"].as_str().unwrap()).unwrap(), bytes);
        let saved_empty = receiver.next().await;
        assert_eq!(fs::metadata(saved_empty["received"].as_str().unwrap()).unwrap().len(), 0);

        let prior = batch.snapshot().remove(0);
        let disk_identity = prior.disk_identity.unwrap();
        let legacy_stamp = Command::new("node")
            .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
            .arg("-p").arg("require('./desktop/lib/transfer-staging').identity(process.argv[1], true)")
            .arg(&source).output().unwrap();
        assert!(legacy_stamp.status.success());
        assert_eq!(String::from_utf8(legacy_stamp.stdout).unwrap().trim(), disk_identity);

        let confirmed = Arc::new(Batch::new("legacy-peer", vec![make_file()], &target));
        let identity = Identity::load(&receiver.directory).unwrap();
        let receipt = PreviousReceipt { receipt_id: prior.receipt_id, disk_identity: disk_identity.clone() };
        send(confirmed.clone(), identity, target.clone(), info.clone(), Some(receipt)).await.unwrap();
        assert_eq!(confirmed.snapshot()[0].receipt_id, prior.receipt_id);
        assert_eq!(confirmed.snapshot()[0].status, "delivered");

        // A receipt must no longer suppress an upload if the receiver's copy disappeared.
        fs::remove_file(saved["received"].as_str().unwrap()).unwrap();
        let replaced = Arc::new(Batch::new("legacy-peer", vec![make_file()], &target));
        let identity = Identity::load(&receiver.directory).unwrap();
        let receipt = PreviousReceipt { receipt_id: prior.receipt_id, disk_identity: disk_identity.clone() };
        send(replaced.clone(), identity, target.clone(), info.clone(), Some(receipt)).await.unwrap();
        let renewed_receipt = replaced.snapshot()[0].receipt_id;
        assert_ne!(renewed_receipt, prior.receipt_id);
        assert_eq!(receiver.next().await["offered"], true);
        let saved = receiver.next().await;
        assert_eq!(fs::read(saved["received"].as_str().unwrap()).unwrap(), bytes);

        fs::remove_file(&source).unwrap();
        let changed = vec![86_u8; bytes.len()];
        fs::write(&source, &changed).unwrap();
        let resent = Arc::new(Batch::new("legacy-peer", vec![make_file()], &target));
        let identity = Identity::load(&receiver.directory).unwrap();
        let receipt = PreviousReceipt { receipt_id: renewed_receipt, disk_identity };
        send(resent.clone(), identity, target, info, Some(receipt)).await.unwrap();
        assert_ne!(resent.snapshot()[0].receipt_id, renewed_receipt);
        let offer = receiver.next().await;
        assert_eq!(offer["names"], json!(["资料/source.bin"]));
        let saved = receiver.next().await;
        assert_eq!(fs::read(saved["received"].as_str().unwrap()).unwrap(), changed);
    }

    #[tokio::test]
    #[ignore = "requires the legacy test peer and its npm dependencies"]
    async fn rust_directory_routes_pairing_and_messages_to_a_legacy_peer() {
        let mut legacy = LegacyPeer::receive("approve_control");
        let remote = legacy.next().await;
        let identity = Identity::open(&legacy.directory).unwrap();
        let own = identity.fingerprint().unwrap();
        let info = json!({
            "alias": "Rust control fixture", "version": "2.2", "deviceModel": "win32", "deviceType": "desktop",
            "fingerprint": own, "port": 53317, "protocol": "https",
            "locallink": { "messages": 1, "receipts": 1 },
        });
        let endpoint = std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, remote["port"].as_u64().unwrap() as u16);
        let discovered = crate::registration::discover(&identity, endpoint, info.clone()).await.unwrap();
        let directory = crate::peers::Peers::new(own.clone());
        let peer = directory.observe(discovered, true).unwrap();
        let target = directory.target(&peer, &identity, &info).await.unwrap();
        assert!(target.messages && target.receipts && target.stream_digest);
        assert_eq!(target.ip, IpAddr::V4(Ipv4Addr::LOCALHOST));

        request_pair(&Batch::control(), identity, &target, info.clone()).await.unwrap();
        assert_eq!(legacy.next().await["pairedPeer"], format!("localsend:{own}"));
        let state = crate::incoming::Receiver::new(legacy.directory.join("Inbox"), info.clone(),
            &legacy.directory.join("local-preview.sqlite")).unwrap();
        assert_eq!(directory.snapshot(&state).unwrap()[0]["trust"], json!({}));
        state.commit_pair(&peer, &target.alias).unwrap();
        let peers = directory.snapshot(&state).unwrap();
        assert_eq!(peers[0]["trust"]["paired"], true);
        assert_eq!(peers[0]["manualEndpoint"], true);

        let text = "Rust 发出的跨版本消息";
        let batch = Batch::text(&peer, text.to_owned(), &target);
        let identity = Identity::load(&legacy.directory).unwrap();
        send_message(&batch, identity, target, info).await.unwrap();
        assert_eq!(legacy.next().await["offered"], true);
        let received = legacy.next().await;
        assert_eq!(received["authenticated"], true);
        assert_eq!(received["text"], text);
        assert_eq!(batch.snapshot()[0].status, "delivered");
        state.change_trust(&peer, Some(true), false).unwrap();
        assert_eq!(directory.snapshot(&state).unwrap()[0]["trust"]["autoReceive"], true);
    }

    #[tokio::test]
    #[ignore = "requires the legacy test peer and its npm dependencies"]
    async fn sends_verified_files_and_propagates_decline_and_cancel() {
        for mode in ["accept", "reject", "hold"] {
            let mut receiver = LegacyPeer::receive(mode);
            let remote = receiver.next().await;
            let work = &receiver.directory;
            let identity = Identity::open(work).unwrap();
            let target = Target {
                ip: Ipv4Addr::LOCALHOST.into(), port: remote["port"].as_u64().unwrap() as u16,
                fingerprint: remote["fingerprint"].as_str().unwrap().to_owned(),
                local_address: Some(Ipv4Addr::LOCALHOST.into()), route_label: Some("Loopback".to_owned()),
                stream_digest: false, receipts: false, alias: "LocalSend".to_owned(), messages: false,
            };
            let info = json!({
                "alias": "Rust transfer fixture", "version": "2.2", "deviceModel": "win32", "deviceType": "desktop",
                "fingerprint": identity.fingerprint().unwrap(), "port": 53317, "protocol": "https",
            });
            let payload = (0..(BUFFER + 17)).map(|n| (n % 251) as u8).collect::<Vec<_>>();
            let path = work.join("source.bin");
            fs::write(&path, &payload).unwrap();
            let mut files = vec![TransferFile { path, name: "资料/source.bin".to_owned() }];
            if mode == "accept" {
                let empty = work.join("empty.txt");
                fs::write(&empty, []).unwrap();
                files.push(TransferFile { path: empty, name: "资料/empty.txt".to_owned() });
            }
            let batch = Arc::new(Batch::new("fixture-peer", files, &target));
            let task = tokio::spawn(send(batch.clone(), identity, target, info, None));
            assert_eq!(receiver.next().await["offered"], true);
            if mode == "hold" { batch.cancel(); }
            let result = tokio::time::timeout(Duration::from_secs(10), task).await.unwrap().unwrap();
            match mode {
                "accept" => {
                    result.unwrap();
                    let transferred = batch.snapshot();
                    let destination = receiver.next().await;
                    let path = PathBuf::from(destination["received"].as_str().unwrap());
                    assert_eq!(fs::read(&path).unwrap(), payload);
                    let destination = receiver.next().await;
                    assert_eq!(fs::metadata(destination["received"].as_str().unwrap()).unwrap().len(), 0);
                    assert!(transferred.iter().all(|record| record.status == "delivered" && record.bytes == record.size));
                }
                "reject" => assert!(result.unwrap_err().contains("HTTP 403")),
                _ => {
                    let reason = result.unwrap_err();
                    batch.finish(Some(&reason));
                    assert_eq!(batch.snapshot()[0].status, "cancelled");
                }
            }
        }
    }
}
