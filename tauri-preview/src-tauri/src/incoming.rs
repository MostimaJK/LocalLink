mod store;

use crate::{file_send, identity::Identity, incoming_disk::{self, Failure, Upload}};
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
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::oneshot;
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
    started_at: u64,
    direction: &'static str,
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
}

struct Pending {
    sender: String,
    offer: Value,
    decision: oneshot::Sender<bool>,
    reserved: u64,
}

struct Session {
    address: PeerIp,
    authenticated: Option<String>,
    files: IndexMap<String, Entry>,
    cancel: CancellationToken,
    used_at: Instant,
}

impl Session {
    fn reserved(&self) -> u64 {
        self.files.values()
            .filter(|entry| matches!(entry.record.status, "queued" | "receiving"))
            .map(|entry| entry.record.size.saturating_sub(entry.record.bytes))
            .sum()
    }

    fn active(&self) -> bool {
        self.files.values().any(|entry| matches!(entry.record.status, "queued" | "receiving"))
    }
}

#[derive(Default)]
struct State {
    pending: HashMap<Uuid, Pending>,
    deciding: HashMap<Uuid, (String, u64)>,
    sessions: HashMap<Uuid, Session>,
    history: Vec<Record>,
}

pub struct Receiver {
    root: PathBuf,
    info: Mutex<Value>,
    state: Mutex<State>,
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

    pub async fn stop(mut self) {
        self.request_stop();
        self.handle.wait_stopped().await;
    }

    fn request_stop(&mut self) {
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
            root: root.canonicalize().map_err(|error| error.to_string())?,
            info: Mutex::new(info),
            state: Mutex::new(State::default()),
            store: Arc::new(store::Store::open(database)?),
        }))
    }

    pub async fn listen(self: &Arc<Self>, port: u16, identity: Identity) -> Result<Listener, String> {
        let fingerprint = identity.fingerprint()?;
        let (stop, stop_rx) = oneshot::channel();
        let tls = TlsConfig { cert: identity.cert, private_key: identity.private };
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

    pub fn offers(&self) -> Vec<Value> {
        self.state.lock().expect("receiver state").pending.values()
            .map(|entry| entry.offer.clone()).collect()
    }

    pub fn records(&self) -> Vec<Record> {
        let state = self.state.lock().expect("receiver state");
        state.sessions.values().flat_map(|session| session.files.values())
            .map(|file| file.record.clone()).chain(state.history.iter().cloned()).collect()
    }

    pub fn decide(&self, id: Uuid, accept: bool) -> bool {
        let mut state = self.state.lock().expect("receiver state");
        let Some(pending) = state.pending.remove(&id) else { return false };
        if accept {
            // Keep the reservation until the request installs its session or exits.
            state.deciding.insert(id, (pending.sender, pending.reserved));
        }
        pending.decision.send(accept).is_ok()
    }

    async fn route(self: Arc<Self>, request: Request<Incoming>, client: RequestClientInfo) -> Response<DispatchBody> {
        let path = request.uri().path().strip_prefix(ROOT);
        match (request.method(), path) {
            (&Method::GET, Some("info")) => self.info(),
            (&Method::POST, Some("register")) => self.info(),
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
        let id = Uuid::new_v4();
        let alias: String = manifest.info["alias"].as_str().unwrap_or("Nearby device").chars().take(100).collect();
        let (decision_tx, choice) = oneshot::channel();
        let free = incoming_disk::free_bytes(&self.root).unwrap_or(0);
        {
            let mut state = self.state.lock().expect("receiver state");
            if state.pending.len() + state.sessions.len() + state.deciding.len() >= MAX_SESSIONS
                || state.deciding.values().any(|(sender, _)| sender == &key)
                || state.pending.values().any(|offer| offer.sender == key)
            {
                return response(StatusCode::CONFLICT, None);
            }
            let free_bytes = unreserved(&state, free);
            if total > free_bytes {
                return response(StatusCode::INSUFFICIENT_STORAGE, None);
            }
            let files: Vec<_> = manifest.files.values().map(|file| json!({ "name": file.file_name, "size": file.size })).collect();
            let offer = json!({
                "kind": "receive", "id": id, "alias": alias, "ip": address.to_string(), "peerId": peer,
                "authenticatedPeerId": if proven { Some(&peer) } else { None },
                "files": files, "total": total, "freeBytes": free_bytes,
            });
            state.pending.insert(id, Pending { sender: key.clone(), decision: decision_tx, offer, reserved: total });
        }
        let _guard = PendingGuard { receive: self.clone(), id };
        if !matches!(tokio::time::timeout(DECISION_TIMEOUT, choice).await, Ok(Ok(true))) {
            return response(StatusCode::FORBIDDEN, None);
        }

        let free = incoming_disk::free_bytes(&self.root).unwrap_or(0);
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
                size: file.size, bytes: 0, started_at: start + index as u64, direction: "incoming",
                status: "queued", authenticated: proven, route_remote: address.to_string(),
                path: None, disk_identity: None, error: None,
            };
            tokens.insert(file_id.clone(), token);
            files.insert(file_id, Entry { file, token, record });
        }
        state.sessions.insert(id, Session { address, authenticated, files,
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
        let (name, size, sha256, stream_digest, cancel) = {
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
            session.used_at = Instant::now();
            (entry.file.file_name.clone(), entry.file.size, entry.file.sha256.clone(), entry.file.stream_digest, session.cancel.clone())
        };
        let mut guard = UploadGuard { receive: self.clone(), id, file: file_id.clone(), finished: false };
        let result = incoming_disk::receive(
            &self.root, Upload { name: &name, size, sha256: sha256.as_deref(), stream_digest },
            request.into_body(), &cancel, |bytes| self.progress(id, file_id, bytes),
        ).await;
        let status = match &result {
            Ok(_) => StatusCode::OK,
            Err(Failure::Integrity) => StatusCode::UNPROCESSABLE_ENTITY,
            Err(Failure::Cancelled) => StatusCode::FORBIDDEN,
            Err(Failure::Timeout) => StatusCode::REQUEST_TIMEOUT,
            Err(Failure::Io(_)) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        let record = self.complete(id, file_id, result);
        guard.finished = true;
        if let Some(record) = record {
            if self.save(record).await.is_err() {
                return response(StatusCode::INTERNAL_SERVER_ERROR, None);
            }
        }
        response(status, None)
    }

    fn progress(&self, id: Uuid, file_id: &str, bytes: u64) {
        let mut state = self.state.lock().expect("receiver state");
        if let Some(session) = state.sessions.get_mut(&id) {
            session.used_at = Instant::now();
            if let Some(entry) = session.files.get_mut(file_id) {
                entry.record.bytes = bytes;
            }
        }
    }

    fn complete(&self, id: Uuid, file_id: &str, result: Result<incoming_disk::Destination, Failure>) -> Option<Record> {
        let mut state = self.state.lock().expect("receiver state");
        let session = state.sessions.get_mut(&id)?;
        let entry = session.files.get_mut(file_id)?;
        if entry.record.status != "receiving" { return None; }
        match result {
            Ok(result) => {
                entry.record.status = "received";
                entry.record.path = Some(result.path);
                entry.record.disk_identity = result.disk_identity;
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
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || store.save(&record)).await.map_err(|error| error.to_string())?
    }

    fn persist_in_background(&self, record: Record) {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || store.save(&record));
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
            if let Some(record) = self.receive.complete(self.id, &self.file, Err(Failure::Io("Sender disconnected".to_owned()))) {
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
