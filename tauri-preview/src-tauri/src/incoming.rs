mod store;
pub use store::{InboxGrant, TransferFilters};

use crate::{file_send, identity::Identity, incoming_disk::{self, Failure, Progress, Upload}};
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Incoming, Method, Request, Response, StatusCode};
use indexmap::IndexMap;
use localsend::http::{
    server::{self, DispatchBody, PeerIp, RequestClientInfo, ServerHandle, TlsConfig},
    state::ClientInfo,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const ROOT: &str = "/api/localsend/v2/";
const MAX_METADATA: usize = 32 * 1024 * 1024;
const MAX_BYTES: u64 = (1_u64 << 53) - 1;
const MAX_SESSIONS: usize = 16;
const DECISION_TIMEOUT: Duration = Duration::from_secs(90);
const SESSION_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfferedFile {
    file_name: String,
    size: u64,
    sha256: Option<String>,
    file_type: Option<String>,
    preview: Option<String>,
    #[serde(default)]
    stream_digest: bool,
}

#[derive(Deserialize)]
struct Manifest {
    info: Value,
    files: IndexMap<String, OfferedFile>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    id: Uuid,
    batch_id: Uuid,
    batch_count: usize,
    peer_id: String,
    receipt_id: Option<String>,
    name: String,
    size: u64,
    bytes: u64,
    rate: u64,
    started_at: u64,
    direction: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    status: &'static str,
    authenticated: bool,
    route_remote: String,
    path: Option<PathBuf>,
    disk_identity: Option<String>,
    error: Option<String>,
}

struct Entry {
    file: OfferedFile,
    token: Uuid,
    record: Record,
    started: Option<Instant>,
}

struct Pending {
    sender: String,
    offer: Value,
    decision: oneshot::Sender<bool>,
    reserved: u64,
}

struct Session {
    root: PathBuf,
    address: PeerIp,
    authenticated: Option<String>,
    files: IndexMap<String, Entry>,
    cancel: CancellationToken,
    used_at: Instant,
}

impl Session {
    fn reserved(&self) -> u64 {
        self.files.values()
            .filter(|entry| matches!(entry.record.status, "queued" | "receiving" | "verifying"))
            .map(|entry| entry.record.size.saturating_sub(entry.record.bytes))
            .sum()
    }

    fn active(&self) -> bool {
        self.files.values().any(|entry| matches!(entry.record.status, "queued" | "receiving" | "verifying"))
    }
}

#[derive(Default)]
struct State {
    paused: bool,
    active_requests: usize,
    pending: HashMap<Uuid, Pending>,
    deciding: HashMap<Uuid, (String, u64)>,
    sessions: HashMap<Uuid, Session>,
    history: Vec<Record>,
}

fn report_result(results: Option<&mpsc::UnboundedSender<Value>>, record: &impl Serialize) {
    if let Some(sender) = results {
        if let Ok(value) = serde_json::to_value(record) {
            let _ = sender.send(value);
        }
    }
}

pub struct Receiver {
    root: Mutex<PathBuf>,
    info: Mutex<Value>,
    state: Mutex<State>,
    observer: Mutex<Option<mpsc::Sender<Value>>>,
    results: OnceLock<mpsc::UnboundedSender<Value>>,
    store: Arc<store::Store>,
}

pub struct Listener {
    handle: ServerHandle,
    stop: Option<oneshot::Sender<()>>,
    cancel: CancellationToken,
}

impl Listener {
    pub fn port(&self) -> u16 {
        self.handle.port()
    }

    #[cfg(test)]
    pub async fn stop(mut self) {
        self.request_stop();
        self.handle.wait_stopped().await;
    }

    pub fn request_stop(&mut self) {
        self.cancel.cancel();
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.request_stop();
    }
}

impl Receiver {
    pub fn new(root: PathBuf, info: Value, database: &Path) -> Result<Arc<Self>, String> {
        std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
        Ok(Arc::new(Self {
            root: Mutex::new(root.canonicalize().map_err(|error| error.to_string())?),
            info: Mutex::new(info),
            state: Mutex::new(State::default()),
            observer: Mutex::new(None),
            results: OnceLock::new(),
            store: Arc::new(store::Store::open(database)?),
        }))
    }

    pub async fn listen(self: &Arc<Self>, port: u16, identity: &Identity) -> Result<Listener, String> {
        let fingerprint = identity.fingerprint()?;
        let (stop, stop_rx) = oneshot::channel();
        let tls = TlsConfig { cert: identity.cert.clone(), private_key: identity.private.clone() };
        let info = ClientInfo {
            alias: String::new(), version: "2.2".to_owned(), device_model: None, device_type: None,
            token: fingerprint,
        };
        let receive = self.clone();
        let handle = server::start_with_dispatcher(
            port, Some(tls), info, None, None, Default::default(), stop_rx,
            Some(Arc::new(move |request, client| {
                let receive = receive.clone();
                Box::pin(async move { receive.route(request, client).await })
            })),
        ).await.map_err(|error| error.to_string())?;

        self.info.lock().expect("receiver info")["port"] = json!(handle.port());
        let cancel = CancellationToken::new();
        tokio::spawn({
            let cancel = cancel.clone();
            let receive = Arc::downgrade(self);
            async move {
                let mut timer = tokio::time::interval(Duration::from_secs(5));
                loop {
                    tokio::select! {
                        _ = cancel.cancelled() => break,
                        _ = timer.tick() => {
                            let Some(receive) = receive.upgrade() else { break };
                            receive.sweep();
                        }
                    }
                }
            }
        });
        Ok(Listener { handle, stop: Some(stop), cancel })
    }

    pub fn device_directory(&self, active: &[Value]) -> Result<Vec<Value>, String> {
        self.store.device_directory(active)
    }

    pub fn edit_device(&self, id: &str, patch: Value) -> Result<Value, String> {
        self.store.edit_device(id, patch)
    }

    pub fn search_device_files(&self, query: &str) -> Result<Vec<String>, String> {
        self.store.search_device_files(query)
    }

    pub fn shell_preferences(&self) -> Result<Value, String> {
        self.store.shell_preferences()
    }

    pub fn save_shell_preference(&self, key: &str, value: Value) -> Result<(), String> {
        self.store.save_shell_preference(key, value)
    }

    pub fn inbox_scope(&self) -> Result<crate::agent_bridge::Scope, String> {
        self.store.inbox_scope()
    }

    pub fn set_inbox_scope(&self, mode: crate::agent_bridge::ScopeMode, folder: Option<&Path>) -> Result<(), String> {
        self.store.set_inbox_scope(mode, folder)
    }

    pub fn save_inbox_bridge(&self, bridge: &crate::agent_bridge::Descriptor) -> Result<(), String> {
        self.store.save_inbox_bridge(bridge)
    }

    pub fn inbox_grant(&self, scope: InboxGrant, id: &str, grant: Option<bool>) -> Result<bool, String> {
        self.store.inbox_grant(scope, id, grant)
    }

    pub fn profile_loaded(&self) -> bool {
        self.store.source_loaded()
    }

    pub fn profile_alias(&self) -> Result<Option<String>, String> {
        self.store.alias()
    }

    pub fn setting(&self, key: &str) -> Result<Option<Value>, String> {
        self.store.live_preference(key)
    }

    pub fn transfer_rows(&self, filters: TransferFilters, active: &[Value]) -> Result<Value, String> {
        self.store.transfer_rows(filters, active)
    }

    pub fn remove_record(&self, id: &str) -> Result<(), String> {
        self.store.remove_record(id)
    }

    pub fn received_record(&self, id: &str) -> Result<Value, String> {
        self.store.received_record(id)
    }

    pub fn mark_received_removed(&self, id: &str, path: &std::path::Path) -> Result<(), String> {
        self.store.mark_received_removed(id, path)
    }

    pub fn conversation(&self, peer_id: &str, query: &str, offset: u32) -> Result<Value, String> {
        self.store.conversation(peer_id, query, offset)
    }

    pub fn transfer_path(&self, id: &str) -> Result<PathBuf, String> {
        self.store.transfer_path(id)
    }

    pub fn history(&self) -> Result<Vec<Value>, String> {
        self.store.history()
    }

    pub fn device_history(&self, filters: Value) -> Result<Value, String> {
        self.store.device_history(filters)
    }

    pub fn retry_source(&self, id: &str) -> Result<Value, String> {
        self.store.retry_source(id)
    }

    pub fn save_outgoing(&self, records: &[crate::file_send::Record]) -> Result<(), String> {
        self.store.save_outgoing(records)?;
        for record in records {
            report_result(self.results.get(), record);
        }
        Ok(())
    }

    pub fn publish_transfer_results(&self, sender: mpsc::UnboundedSender<Value>) {
        let _ = self.results.set(sender);
    }

    pub fn change_directory(&self, directory: &std::path::Path) -> Result<PathBuf, String> {
        if !directory.is_absolute() {
            return Err("Enter an absolute receive directory".to_owned());
        }
        std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        let directory = directory.canonicalize().map_err(|error| error.to_string())?;
        self.store.save_receive_directory(&directory)?;
        *self.root.lock().expect("receive root") = directory.clone();
        Ok(dunce::simplified(&directory).to_path_buf())
    }

    pub fn directory(&self) -> PathBuf {
        self.root.lock().expect("receive root").clone()
    }

    pub fn browser_receipt_limit(&self) -> Option<Duration> {
        self.store.browser_receipt_limit()
    }

    pub async fn save_browser_record(&self, record: Value) -> Result<(), String> {
        let store = self.store.clone();
        let results = self.results.get().cloned();
        tokio::task::spawn_blocking(move || {
            store.save_browser_record(&record)?;
            report_result(results.as_ref(), &record);
            Ok(())
        })
            .await.map_err(|error| error.to_string())?
    }

    pub fn announcement(&self) -> Value {
        self.info.lock().expect("receiver info").clone()
    }

    pub fn trust(&self, peer: &str) -> Result<Value, String> {
        self.store.trust_for(peer)
    }

    pub fn change_trust(&self, peer: &str, auto_receive: Option<bool>, revoke: bool) -> Result<(), String> {
        self.store.change_trust(peer, auto_receive, revoke)
    }

    pub fn commit_pair(&self, peer: &str, alias: &str) -> Result<(), String> {
        self.store.pair(peer, alias)
    }

    pub fn configure(&self, root: PathBuf, announcement: Value, observer: mpsc::Sender<Value>) -> Result<(), String> {
        let root = root.canonicalize().map_err(|error| error.to_string())?;
        *self.root.lock().expect("receive root") = root;
        *self.observer.lock().expect("receive observer") = Some(observer);
        *self.info.lock().expect("receiver info") = announcement;
        Ok(())
    }

    pub fn pause(self: &Arc<Self>) -> Result<Pause, String> {
        let mut state = self.state.lock().expect("receiver state");
        if state.paused || state.active_requests != 0 || !state.sessions.is_empty() {
            return Err("Finish active incoming transfers before continuing".to_owned());
        }
        state.paused = true;
        Ok(Pause(self.clone()))
    }

    fn activity(self: &Arc<Self>) -> Option<Activity> {
        let mut state = self.state.lock().expect("receiver state");
        if state.paused { return None; }
        state.active_requests += 1;
        Some(Activity(self.clone()))
    }

    pub fn active_records(&self) -> Vec<Record> {
        let state = self.state.lock().expect("receiver state");
        state.sessions.values().flat_map(|session| session.files.values())
            .filter(|entry| matches!(entry.record.status, "queued" | "receiving" | "verifying"))
            .map(|entry| entry.record.clone()).collect()
    }

    pub fn cancel_record(&self, id: Uuid) -> bool {
        let records = {
            let mut state = self.state.lock().expect("receiver state");
            let Some((batch, session)) = state.sessions.iter_mut().find(|(_, session)| {
                session.files.values().any(|entry| entry.record.id == id && matches!(entry.record.status, "queued" | "receiving" | "verifying"))
            }) else { return false };
            let batch = *batch;
            let records = stop_session(session, "Cancelled", "cancelled");
            retire(&mut state, batch);
            records
        };
        for record in records { self.persist_in_background(record); }
        true
    }

    pub fn offers(&self) -> Vec<Value> {
        self.state.lock().expect("receiver state").pending.values()
            .map(|entry| entry.offer.clone()).collect()
    }

    #[cfg(test)]
    pub fn records(&self) -> Vec<Record> {
        let state = self.state.lock().expect("receiver state");
        state.sessions.values().flat_map(|session| session.files.values())
            .map(|file| file.record.clone()).chain(state.history.iter().cloned()).collect()
    }

    pub fn decide(&self, id: Uuid, accept: bool) -> bool {
        self.decide_receipt(id, accept, false).unwrap_or(false)
    }

    pub fn decide_receipt(&self, id: Uuid, accept: bool, remember: bool) -> Result<bool, String> {
        let mut state = self.state.lock().expect("receiver state");
        let Some(pending) = state.pending.remove(&id) else { return Ok(false) };
        if accept {
            // Keep the reservation until the request installs its session or exits.
            state.deciding.insert(id, (pending.sender, pending.reserved));
        }
        let accepted = pending.decision.send(accept).is_ok();
        drop(state);
        if accept && accepted && remember && pending.offer["mayRemember"] == true {
            if let Some(peer) = pending.offer["authenticatedPeerId"].as_str() {
                self.store.change_trust(peer, Some(true), false)?;
            }
        }
        Ok(accepted)
    }

    async fn route(self: Arc<Self>, request: Request<Incoming>, client: RequestClientInfo) -> Response<DispatchBody> {
        if self.info.lock().expect("receiver info")["alias"].as_str().is_none() {
            return response(StatusCode::SERVICE_UNAVAILABLE, None);
        }
        let path = request.uri().path().strip_prefix(ROOT);
        let _activity = if matches!(path, Some("prepare-upload" | "upload" | "cancel" | "locallink-message" | "locallink-pair")) {
            let Some(activity) = self.activity() else { return response(StatusCode::CONFLICT, None) };
            Some(activity)
        } else { None };
        match (request.method(), path) {
            (&Method::GET, Some("info")) => self.info(),
            (&Method::POST, Some("register")) => self.register(request, client).await,
            (&Method::POST, Some("locallink-pair")) => self.pair(request, client).await,
            (&Method::POST, Some("locallink-message")) => self.message(request, client).await,
            (&Method::POST, Some("locallink-clipboard" | "speed-upload" | "speed-download")) => response(StatusCode::FORBIDDEN, None),
            (&Method::POST, Some("prepare-upload")) => self.prepare(request, client).await,
            (&Method::POST, Some("upload")) => self.upload(request, client).await,
            (&Method::POST, Some("cancel")) => self.cancel(request, client).await,
            (&Method::POST, Some("locallink-receipts")) => self.confirm_receipts(request, client).await,
            _ => response(StatusCode::NOT_FOUND, None),
        }
    }

    fn info(&self) -> Response<DispatchBody> {
        response(StatusCode::OK, Some(self.info.lock().expect("receiver info").clone()))
    }

    async fn register(&self, request: Request<Incoming>, client: RequestClientInfo) -> Response<DispatchBody> {
        let Ok(info) = json_body::<Value>(request.into_body(), 1024 * 1024).await else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        self.observe(&info, client.peer_ip());
        self.info()
    }

    fn observe(&self, info: &Value, address: PeerIp) {
        if !valid_peer(info) { return; }
        if let Some(observer) = self.observer.lock().expect("receive observer").as_ref() {
            let _ = observer.try_send(json!({ "info": info, "ip": address.ip }));
        }
    }

    async fn receive_policy(&self, peer: &str, total: u64, proven: bool) -> (bool, bool, Option<f64>) {
        let peer = peer.to_owned();
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || store.receive_policy(&peer, total, proven))
            .await.ok().and_then(Result::ok).unwrap_or_default()
    }

    async fn pair(
        self: &Arc<Self>, request: Request<Incoming>, client: RequestClientInfo,
    ) -> Response<DispatchBody> {
        let Ok(body) = json_body::<ControlMessage>(request.into_body(), 1024 * 1024).await else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let Some(fingerprint) = claimed_peer(&body.info) else {
            return response(StatusCode::FORBIDDEN, None);
        };
        if certified(&client).as_deref() != Some(fingerprint.as_str()) {
            return response(StatusCode::FORBIDDEN, None);
        }
        let address = client.peer_ip();
        let peer = format!("localsend:{fingerprint}");
        let alias = display_alias(&body.info, address);
        self.observe(&body.info, address);
        let id = Uuid::new_v4();
        let offer = json!({
            "id": id, "peerId": peer, "kind": "pair", "alias": alias,
            "fingerprint": fingerprint, "files": [],
        });
        if let Err(status) = self.prompt(id, fingerprint, offer, false).await {
            return response(status, None);
        }
        let store = self.store.clone();
        if !matches!(tokio::task::spawn_blocking(move || store.pair(&peer, &alias)).await, Ok(Ok(()))) {
            return response(StatusCode::INTERNAL_SERVER_ERROR, None);
        }
        response(StatusCode::OK, Some(json!({ "paired": true })))
    }

    async fn message(
        self: &Arc<Self>, request: Request<Incoming>, client: RequestClientInfo,
    ) -> Response<DispatchBody> {
        let Ok(body) = json_body::<ControlMessage>(request.into_body(), 1024 * 1024).await else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let Some(fingerprint) = claimed_peer(&body.info) else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let Some(text) = body.text.filter(|text| !text.trim().is_empty() && text.len() <= 65536) else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let size = text.len() as u64;
        let address = client.peer_ip();
        let verified = certified(&client);
        let proven = verified.as_deref() == Some(fingerprint.as_str());
        let peer = format!("localsend:{fingerprint}");
        self.observe(&body.info, address);
        let id = Uuid::new_v4();
        let (automatic, may_remember, large_threshold) = self.receive_policy(&peer, size, proven).await;
        let offer = json!({
            "id": id, "kind": "receive", "peerId": peer, "alias": display_alias(&body.info, address),
            "mayRemember": may_remember, "largeThreshold": large_threshold,
            "authenticatedPeerId": if proven { Some(&peer) } else { None },
            "ip": address.to_string(), "total": size,
            "files": [{ "name": text.chars().take(160).collect::<String>(), "size": size }],
        });
        let key = verified.unwrap_or_else(|| address.to_string());
        if let Err(status) = self.prompt(id, key, offer, automatic).await {
            return response(status, None);
        }
        let record = Record {
            id, batch_id: id, batch_count: 1, peer_id: peer, receipt_id: None, name: "Message".to_owned(),
            size, bytes: size, rate: 0, started_at: millis(), direction: "incoming", status: "received",
            kind: Some("text"), text: Some(text), authenticated: proven,
            route_remote: address.to_string(), path: None, disk_identity: None, error: None,
        };
        if self.save(record).await.is_err() { return response(StatusCode::INTERNAL_SERVER_ERROR, None); }
        response(StatusCode::OK, Some(json!({ "received": true })))
    }

    async fn prompt(
        self: &Arc<Self>, id: Uuid, key: String, offer: Value, automatic: bool,
    ) -> Result<(), StatusCode> {
        let (decision, choice) = oneshot::channel();
        {
            let mut state = self.state.lock().expect("receiver state");
            if busy(&state, &key) {
                return Err(StatusCode::CONFLICT);
            }
            state.pending.insert(id, Pending { sender: key, offer, decision, reserved: 0 });
        }
        let _guard = PendingGuard { receive: self.clone(), id };
        if automatic {
            self.decide(id, true);
        }
        wait_decision(choice).await
    }

    async fn prepare(
        self: &Arc<Self>, request: Request<Incoming>, client: RequestClientInfo,
    ) -> Response<DispatchBody> {
        let Ok(manifest) = json_body::<Manifest>(request.into_body(), MAX_METADATA).await else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let Some(fingerprint) = manifest.info["fingerprint"].as_str().filter(|value| !value.is_empty() && value.len() <= 128) else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let peer = format!("localsend:{}", normalize(fingerprint));
        let authenticated = certified(&client);
        let proven = authenticated.as_deref() == peer.strip_prefix("localsend:");
        let address = client.peer_ip();
        let key = authenticated.clone().unwrap_or_else(|| address.to_string());
        let mut total = 0_u64;
        if manifest.files.is_empty() {
            return response(StatusCode::BAD_REQUEST, None);
        }
        for (id, file) in &manifest.files {
            let Some(size) = total.checked_add(file.size).filter(|sum| *sum <= MAX_BYTES) else {
                return response(StatusCode::BAD_REQUEST, None);
            };
            total = size;
            if id.is_empty() || id.len() > 128 || !file_send::valid_relative(&file.file_name)
                || file.sha256.as_deref().is_some_and(|hash| hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
            {
                return response(StatusCode::BAD_REQUEST, None);
            }
        }
        self.observe(&manifest.info, address);
        let id = Uuid::new_v4();
        let alias = display_alias(&manifest.info, address);
        let (automatic, may_remember, large_threshold) = self.receive_policy(&peer, total, proven).await;
        let (decision_tx, choice) = oneshot::channel();
        let root = self.root.lock().expect("receive root").clone();
        let free = incoming_disk::free_bytes(&root).unwrap_or(0);
        let free_bytes = {
            let mut state = self.state.lock().expect("receiver state");
            if busy(&state, &key) {
                return response(StatusCode::CONFLICT, None);
            }
            let free_bytes = unreserved(&state, free);
            let files: Vec<_> = manifest.files.values().map(|file| json!({ "name": file.file_name, "size": file.size })).collect();
            let offer = json!({
                "kind": "receive", "id": id, "alias": alias, "ip": address.to_string(), "peerId": peer,
                "authenticatedPeerId": if proven { Some(&peer) } else { None },
                "files": files, "total": total, "freeBytes": free_bytes,
                "mayRemember": may_remember, "largeThreshold": large_threshold,
            });
            state.pending.insert(id, Pending { sender: key.clone(), decision: decision_tx, offer, reserved: total.min(free_bytes) });
            free_bytes
        };
        let _guard = PendingGuard { receive: self.clone(), id };
        if automatic && total <= free_bytes {
            self.decide(id, true);
        }
        if let Err(status) = wait_decision(choice).await {
            return response(status, None);
        }

        let free = incoming_disk::free_bytes(&root).unwrap_or(0);
        let mut state = self.state.lock().expect("receiver state");
        state.deciding.remove(&id);
        if total > unreserved(&state, free) {
            return response(StatusCode::INSUFFICIENT_STORAGE, None);
        }
        let start = millis();
        let count = manifest.files.len();
        let mut tokens = IndexMap::with_capacity(count);
        let mut files = IndexMap::with_capacity(count);
        for (index, (file_id, file)) in manifest.files.into_iter().enumerate() {
            let token = Uuid::new_v4();
            let record = Record {
                id: Uuid::new_v4(), batch_id: id, batch_count: count, peer_id: peer.clone(),
                receipt_id: proven.then(|| file_id.clone()), name: file.file_name.clone(),
                size: file.size, bytes: 0, rate: 0, started_at: start + index as u64, direction: "incoming",
                status: "queued", kind: None, text: None, authenticated: proven, route_remote: address.to_string(),
                path: None, disk_identity: None, error: None,
            };
            tokens.insert(file_id.clone(), token);
            files.insert(file_id, Entry { file, token, record, started: None });
        }
        state.sessions.insert(id, Session { root, address, authenticated, files,
            cancel: CancellationToken::new(), used_at: Instant::now() });
        response(StatusCode::OK, Some(json!({ "sessionId": id, "files": tokens })))
    }

    async fn upload(
        self: &Arc<Self>, request: Request<Incoming>, client: RequestClientInfo,
    ) -> Response<DispatchBody> {
        let query = params(&request);
        let (Some(id), Some(file_id), Some(token)) = (
            query.get("sessionId").and_then(|id| Uuid::parse_str(id).ok()),
            query.get("fileId"),
            query.get("token").and_then(|id| Uuid::parse_str(id).ok()),
        ) else { return response(StatusCode::BAD_REQUEST, None) };
        let (root, name, size, sha256, stream_digest, text_file, cancel) = {
            let mut state = self.state.lock().expect("receiver state");
            let Some(session) = state.sessions.get_mut(&id).filter(|session| matches_client(session, &client)) else {
                return response(StatusCode::FORBIDDEN, None);
            };
            let Some(entry) = session.files.get_mut(file_id).filter(|entry| entry.token == token) else {
                return response(StatusCode::FORBIDDEN, None);
            };
            if entry.record.status != "queued" {
                return response(StatusCode::CONFLICT, None);
            }
            entry.record.status = "receiving";
            let now = Instant::now();
            entry.started = Some(now);
            session.used_at = now;
            let text_file = entry.file.file_type.as_deref() == Some("text/plain")
                && entry.file.preview.is_some() && entry.file.size <= 1024 * 1024;
            (session.root.clone(), entry.file.file_name.clone(), entry.file.size, entry.file.sha256.clone(),
                entry.file.stream_digest, text_file, session.cancel.clone())
        };
        let mut guard = UploadGuard { receive: self.clone(), id, file: file_id.clone(), finished: false };
        let result = incoming_disk::receive(
            &root, Upload { name: &name, size, sha256: sha256.as_deref(), stream_digest },
            request.into_body(), &cancel, |progress| self.progress(id, file_id, progress),
        ).await;
        let status = match &result {
            Ok(_) => StatusCode::OK,
            Err(Failure::Integrity) => StatusCode::UNPROCESSABLE_ENTITY,
            Err(Failure::Cancelled) => StatusCode::FORBIDDEN,
            Err(Failure::Timeout) => StatusCode::REQUEST_TIMEOUT,
            Err(Failure::Io(_)) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        let text = if text_file {
            match &result {
                Ok(file) => read_message(&file.path, size).await,
                Err(_) => None,
            }
        } else { None };
        let record = self.complete(id, file_id, result, text);
        guard.finished = true;
        if let Some(record) = record {
            if self.save(record).await.is_err() {
                return response(StatusCode::INTERNAL_SERVER_ERROR, None);
            }
        }
        response(status, None)
    }

    fn progress(&self, id: Uuid, file_id: &str, progress: Progress) {
        let mut state = self.state.lock().expect("receiver state");
        if let Some(session) = state.sessions.get_mut(&id) {
            session.used_at = Instant::now();
            if let Some(entry) = session.files.get_mut(file_id) {
                match progress {
                    Progress::Bytes(bytes) => {
                        entry.record.bytes = bytes;
                        if let Some(started) = entry.started {
                            entry.record.rate = (u128::from(bytes) * 1000 / started.elapsed().as_millis().max(1)) as u64;
                        }
                    }
                    Progress::Verifying => entry.record.status = "verifying",
                }
            }
        }
    }

    fn complete(&self, id: Uuid, file_id: &str, result: Result<incoming_disk::Destination, Failure>, text: Option<String>) -> Option<Record> {
        let mut state = self.state.lock().expect("receiver state");
        let session = state.sessions.get_mut(&id)?;
        let entry = session.files.get_mut(file_id)?;
        if !matches!(entry.record.status, "receiving" | "verifying") { return None; }
        match result {
            Ok(result) => {
                entry.record.status = "received";
                entry.record.path = Some(result.path);
                entry.record.disk_identity = result.disk_identity;
                if let Some(text) = text {
                    entry.record.kind = Some("text");
                    entry.record.text = Some(text);
                }
            }
            Err(error) => {
                entry.record.status = if matches!(error, Failure::Cancelled) { "cancelled" } else { "failed" };
                entry.record.error = Some(error.to_string());
            }
        }
        session.used_at = Instant::now();
        let record = entry.record.clone();
        retire(&mut state, id);
        Some(record)
    }

    async fn cancel(&self, request: Request<Incoming>, client: RequestClientInfo) -> Response<DispatchBody> {
        let query = params(&request);
        let Some(id) = query.get("sessionId").and_then(|id| Uuid::parse_str(id).ok()) else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        let records = {
            let mut state = self.state.lock().expect("receiver state");
            let Some(session) = state.sessions.get_mut(&id).filter(|session| matches_client(session, &client)) else {
                return response(StatusCode::FORBIDDEN, None);
            };
            let records = stop_session(session, "Cancelled by sender", "cancelled");
            retire(&mut state, id);
            records
        };
        for record in records {
            if self.save(record).await.is_err() {
                return response(StatusCode::INTERNAL_SERVER_ERROR, None);
            }
        }
        response(StatusCode::OK, None)
    }

    async fn confirm_receipts(&self, request: Request<Incoming>, client: RequestClientInfo) -> Response<DispatchBody> {
        let Some(fingerprint) = certified(&client) else {
            return response(StatusCode::FORBIDDEN, None);
        };
        #[derive(Deserialize)]
        struct Query {
            ids: Vec<String>,
        }
        let Ok(Query { ids }) = json_body(request.into_body(), 1024 * 1024).await else {
            return response(StatusCode::BAD_REQUEST, None);
        };
        if ids.len() > 200 || ids.iter().any(|id| id.len() != 36 || Uuid::parse_str(id).is_err()) {
            return response(StatusCode::BAD_REQUEST, None);
        }
        let store = self.store.clone();
        let peer = format!("localsend:{fingerprint}");
        match tokio::task::spawn_blocking(move || store.confirm(&peer, &ids)).await {
            Ok(Ok(confirmed)) => response(StatusCode::OK, Some(json!({ "confirmed": confirmed }))),
            _ => response(StatusCode::INTERNAL_SERVER_ERROR, None),
        }
    }

    async fn save(&self, record: Record) -> Result<(), String> {
        self.persist(record).await.map_err(|error| error.to_string())?
    }

    fn persist_in_background(&self, record: Record) {
        self.persist(record);
    }

    fn persist(&self, record: Record) -> tokio::task::JoinHandle<Result<(), String>> {
        let store = self.store.clone();
        let results = self.results.get().cloned();
        tokio::task::spawn_blocking(move || {
            store.save(&record)?;
            report_result(results.as_ref(), &record);
            Ok(())
        })
    }

    fn sweep(&self) {
        let mut state = self.state.lock().expect("receiver state");
        let expired: Vec<_> = state.sessions.iter().filter(|(_, session)| session.used_at.elapsed() >= SESSION_TIMEOUT)
            .map(|(id, _)| *id).collect();
        for id in expired {
            if let Some(session) = state.sessions.get_mut(&id) {
                for record in stop_session(session, "Transfer timed out", "failed") {
                    self.persist_in_background(record);
                }
            }
            retire(&mut state, id);
        }
    }
}

#[derive(Deserialize)]
struct ControlMessage {
    info: Value,
    text: Option<String>,
}

pub struct Pause(Arc<Receiver>);

impl Drop for Pause {
    fn drop(&mut self) {
        self.0.state.lock().expect("receiver state").paused = false;
    }
}

struct Activity(Arc<Receiver>);

impl Drop for Activity {
    fn drop(&mut self) {
        self.0.state.lock().expect("receiver state").active_requests -= 1;
    }
}

fn busy(state: &State, key: &str) -> bool {
    state.pending.len() + state.sessions.len() + state.deciding.len() >= MAX_SESSIONS
        || state.deciding.values().any(|(sender, _)| sender == key)
        || state.pending.values().any(|offer| offer.sender == key)
}

async fn wait_decision(choice: oneshot::Receiver<bool>) -> Result<(), StatusCode> {
    match tokio::time::timeout(DECISION_TIMEOUT, choice).await {
        Ok(Ok(true)) => Ok(()),
        _ => Err(StatusCode::FORBIDDEN),
    }
}

fn valid_peer(info: &Value) -> bool {
    info["alias"].as_str().is_some_and(|alias| alias.encode_utf16().count() <= 100)
        && info["version"].as_str().is_some_and(|version| version.starts_with("2.") && version.len() <= 64)
        && info["port"].as_u64().is_some_and(|port| (1..=65535).contains(&port))
        && matches!(info["protocol"].as_str(), Some("http" | "https"))
        && info["fingerprint"].as_str().is_some_and(|value| !value.is_empty() && value.encode_utf16().count() <= 128)
}

fn claimed_peer(info: &Value) -> Option<String> {
    if !valid_peer(info) { return None; }
    info["fingerprint"].as_str().map(normalize)
}

fn display_alias(info: &Value, address: PeerIp) -> String {
    info["alias"].as_str().filter(|alias| !alias.is_empty())
        .map(|alias| alias.chars().take(100).collect()).unwrap_or_else(|| address.to_string())
}

struct PendingGuard {
    receive: Arc<Receiver>,
    id: Uuid,
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        let mut state = self.receive.state.lock().expect("receiver state");
        state.pending.remove(&self.id);
        state.deciding.remove(&self.id);
    }
}

struct UploadGuard {
    receive: Arc<Receiver>,
    id: Uuid,
    file: String,
    finished: bool,
}

impl Drop for UploadGuard {
    fn drop(&mut self) {
        if !self.finished {
            if let Some(record) = self.receive.complete(self.id, &self.file, Err(Failure::Io("Sender disconnected".to_owned())), None) {
                self.receive.persist_in_background(record);
            }
        }
    }
}

fn retire(state: &mut State, id: Uuid) {
    if state.sessions.get(&id).is_some_and(|session| !session.active()) {
        if let Some(session) = state.sessions.remove(&id) {
            state.history.extend(session.files.into_values().map(|file| file.record));
            if state.history.len() > 100 {
                state.history.drain(..state.history.len() - 100);
            }
        }
    }
}

fn stop_session(session: &mut Session, reason: &str, status: &'static str) -> Vec<Record> {
    session.cancel.cancel();
    session.files.values_mut().filter(|entry| entry.record.status == "queued").map(|entry| {
        entry.record.status = status;
        entry.record.error = Some(reason.to_owned());
        entry.record.clone()
    }).collect()
}

fn unreserved(state: &State, available: u64) -> u64 {
    state.sessions.values().map(Session::reserved)
        .chain(state.pending.values().map(|entry| entry.reserved))
        .chain(state.deciding.values().map(|(_, reserved)| *reserved))
        .fold(available, u64::saturating_sub)
}

fn matches_client(session: &Session, client: &RequestClientInfo) -> bool {
    session.address == client.peer_ip() && session.authenticated == certified(client)
}

fn certified(client: &RequestClientInfo) -> Option<String> {
    client.authenticated_fingerprint().map(|hash| hash.to_ascii_lowercase())
}

fn normalize(value: &str) -> String {
    value.replace(':', "").to_ascii_lowercase()
}

async fn read_message(path: &Path, size: u64) -> Option<String> {
    use tokio::io::AsyncReadExt;
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut data = Vec::new();
    if file.take(size + 1).read_to_end(&mut data).await.ok()? as u64 != size {
        return None;
    }
    Some(String::from_utf8_lossy(&data).into_owned())
}

fn millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn params(request: &Request<Incoming>) -> HashMap<String, String> {
    url::form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes())
        .into_owned().collect()
}

async fn json_body<T: DeserializeOwned>(body: Incoming, limit: usize) -> Result<T, ()> {
    let data = Limited::new(body, limit).collect().await.map_err(|_| ())?.to_bytes();
    serde_json::from_slice(&data).map_err(|_| ())
}

fn response(status: StatusCode, body: Option<Value>) -> Response<DispatchBody> {
    let bytes = body.map(|value| Bytes::from(value.to_string())).unwrap_or_default();
    let mut response = Response::new(Full::new(bytes).map_err(std::io::Error::other).boxed());
    *response.status_mut() = status;
    response.headers_mut().insert("content-type", hyper::header::HeaderValue::from_static("application/json"));
    response
}

#[cfg(test)]
mod tests;
