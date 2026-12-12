mod room;
mod thumbnail;
mod tls;

#[cfg(test)]
mod tests;

use crate::{incoming::Receiver, incoming_disk::{self, Failure, Upload}};
use bytes::Bytes;
use futures_util::stream;
use http_body::Frame;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited, StreamBody};
use hyper::{
    body::Incoming, header::{self, HeaderValue}, server::conn::http1, service::service_fn,
    Method, Request, Response, StatusCode as Status,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::rand::{SecureRandom, SystemRandom};
use room::{Approved, Choice, DownloadGuard, FileOffer, Member, OfferGuard, Prompt, Relay, SharedFile, State, UploadGuard};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    convert::Infallible,
    fs,
    net::{IpAddr, Ipv4Addr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, net::TcpListener, sync::Notify, task::{JoinHandle, JoinSet}};
use tokio_util::{io::ReaderStream, sync::CancellationToken};
use uuid::Uuid;

const INDEX: &[u8] = include_bytes!("../../../../desktop/src/browser-share/index.html");
const PAGE: &[u8] = include_bytes!("../../../../desktop/src/browser-share/page.js");
const LIFETIME: Duration = Duration::from_secs(15 * 60);
const APPROVAL: Duration = Duration::from_secs(90);
const MAX_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_FILES: usize = 100;
const MAX_RELAYS: usize = 250;

type Body = UnsyncBoxBody<Bytes, std::io::Error>;
type Reply = Result<Response<Body>, Status>;

#[derive(Default)]
pub struct Shares(Arc<tokio::sync::Mutex<Option<Running>>>);

pub struct Running {
    pub room: Arc<Room>,
    listener: Option<JoinHandle<()>>,
}

impl Running {
    async fn stop(mut self) {
        self.room.stop.cancel();
        if let Some(listener) = self.listener.take() {
            let _ = listener.await;
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.room.stop.cancel();
    }
}

impl Shares {
    pub async fn start(
        &self, address: Ipv4Addr, allow_http: bool, multiple: bool, receiver: Arc<Receiver>, cache: &Path,
    ) -> Result<(), String> {
        let mut running = self.0.lock().await;
        if running.as_ref().is_some_and(|running| !running.room.stop.is_cancelled()) {
            return Ok(());
        }
        if let Some(stopped) = running.take() { stopped.stop().await; }
        *running = Some(Room::listen(address, allow_http, multiple, receiver, cache).await?);
        Ok(())
    }

    pub async fn current(&self) -> Option<Arc<Room>> {
        self.0.lock().await.as_ref().filter(|running| !running.room.stop.is_cancelled()).map(|running| running.room.clone())
    }

    pub async fn stop(&self) {
        if let Some(running) = self.0.lock().await.take() {
            running.stop().await;
        }
    }

    pub fn pause(&self) -> Result<tokio::sync::OwnedMutexGuard<Option<Running>>, String> {
        let guard = self.0.clone().try_lock_owned().map_err(|_| "Wait for browser sharing to finish")?;
        if guard.as_ref().is_some_and(|running| !running.room.stop.is_cancelled()) {
            return Err("End browser sharing before continuing".to_owned());
        }
        Ok(guard)
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.0.try_lock() {
            guard.take();
        }
    }
}

pub fn addresses() -> Vec<Ipv4Addr> {
    let mut addresses: Vec<_> = if_addrs::get_if_addrs().unwrap_or_default().into_iter()
        .filter(|interface| !interface.is_loopback()).filter_map(|interface| match interface.ip() {
            IpAddr::V4(address) => Some(address), _ => None,
        }).collect();
    addresses.sort_unstable();
    addresses.dedup();
    addresses
}

pub use tls::configured as tls_configured;

pub struct Room {
    pub id: Uuid,
    address: Ipv4Addr,
    host: String,
    origin: String,
    prefix: String,
    code: String,
    tls: bool,
    multiple: bool,
    started: Instant,
    expires: u64,
    state: Mutex<State>,
    changed: Notify,
    stop: CancellationToken,
    receiver: Arc<Receiver>,
    staging: TempDirectory,
    receipt_limit: Option<Duration>,
}

impl Room {
    async fn listen(
        address: Ipv4Addr, allow_http: bool, multiple: bool, receiver: Arc<Receiver>, cache: &Path,
    ) -> Result<Running, String> {
        let tls = tls::load(LIFETIME)?;
        if tls.is_none() && !allow_http { return Err("HTTP sharing requires confirmation".to_owned()); }
        let listener = TcpListener::bind((address, 0)).await.map_err(display)?;
        let port = listener.local_addr().map_err(display)?.port();
        let hostname = tls.as_ref().map(|(host, _)| host.clone()).unwrap_or_else(|| address.to_string());
        let host = format!("{hostname}:{port}");
        let origin = format!("{}://{host}", if tls.is_some() { "https" } else { "http" });
        let id = Uuid::new_v4();
        let staging = TempDirectory::new(cache, id).map_err(display)?;
        let receipt_limit = receiver.browser_receipt_limit();
        let room = Arc::new(Self {
            id, address, host, origin, prefix: format!("/{}/", secret::<24>()?), code: pin()?,
            tls: tls.is_some(), multiple, started: Instant::now(), expires: room::millis() + 900_000,
            state: Mutex::new(State::default()), changed: Notify::new(), stop: CancellationToken::new(),
            receiver, staging, receipt_limit,
        });
        let acceptor = tls.map(|(_, acceptor)| acceptor);
        let task = tokio::spawn(room.clone().serve(listener, acceptor));
        Ok(Running { room, listener: Some(task) })
    }

    async fn serve(self: Arc<Self>, listener: TcpListener, tls: Option<tokio_rustls::TlsAcceptor>) {
        let mut connections = JoinSet::new();
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                _ = self.stop.cancelled() => break,
                _ = connections.join_next(), if !connections.is_empty() => {}
                _ = tick.tick() => {
                    if self.started.elapsed() >= LIFETIME && self.state().members.is_empty() { break; }
                    self.state().tick(self.receipt_limit);
                    self.changed.notify_waiters();
                }
                connection = listener.accept() => {
                    let Ok((socket, remote)) = connection else { break };
                    if connections.len() >= 16 { continue; }
                    let room = self.clone();
                    let tls = tls.clone();
                    connections.spawn(async move {
                        if let Some(tls) = tls {
                            if let Ok(Ok(stream)) = tokio::time::timeout(Duration::from_secs(15), tls.accept(socket)).await {
                                room.connection(stream, remote.ip()).await;
                            }
                        } else {
                            room.connection(socket, remote.ip()).await;
                        }
                    });
                }
            }
        }
        self.stop.cancel();
        self.changed.notify_waiters();
        connections.shutdown().await;
    }

    async fn connection<T>(self: Arc<Self>, stream: T, remote: IpAddr)
    where T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let _ = http1::Builder::new().timer(TokioTimer::new()).header_read_timeout(Duration::from_secs(15))
            .serve_connection(TokioIo::new(stream), service_fn(move |request| {
                let room = self.clone();
                async move {
                    let result = room.route(request, remote).await;
                    let mut response = result.unwrap_or_else(|status| {
                        let mut denied = empty(status);
                        denied.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
                        denied
                    });
                    let fields = response.headers_mut();
                    fields.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    fields.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
                    fields.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
                    fields.insert("content-security-policy", HeaderValue::from_static(
                        "default-src 'none'; script-src 'self'; img-src 'self' blob:; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                    ));
                    Ok::<_, Infallible>(response)
                }
            })).await;
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("browser room state")
    }

    fn max_members(&self) -> usize { if self.multiple { 8 } else { 1 } }

    pub fn snapshot(&self) -> Value {
        let state = self.state();
        let members: Vec<_> = state.members.values().filter(|member| !member.away)
            .map(|member| json!({ "number": member.number, "platform": member.platform })).collect();
        let can_invite = members.len() < self.max_members() && state.attempts < 5 && self.started.elapsed() < LIFETIME;
        let shared: Vec<_> = state.local_files.iter().cloned().chain(state.relays.values().map(Relay::summary)).collect();
        let files: Vec<_> = state.files.values().map(SharedFile::summary).collect();
        json!({
            "address": self.address, "multiple": self.multiple, "roomId": self.id, "members": members,
            "messages": state.messages, "sharedFiles": shared, "files": files, "paired": !state.members.is_empty(),
            "pairedCount": state.members.len(), "expires": self.expires,
            "url": can_invite.then(|| format!("{}{}", self.origin, self.prefix)),
            "code": can_invite.then_some(&self.code),
        })
    }

    pub fn offers(&self) -> Vec<Value> {
        self.state().prompts.values().filter(|prompt| prompt.host == Choice::Pending)
            .map(|prompt| prompt.offer.clone()).collect()
    }

    pub fn message(&self, text: &str) -> bool {
        self.state().message(0, text)
    }

    pub fn decide(self: &Arc<Self>, id: Uuid, accept: bool) -> bool {
        let relays = {
            let mut state = self.state();
            let relays = state.prompts.get(&id).map(|prompt| prompt.relays.clone()).unwrap_or_default();
            if !state.host_decision(id, if accept { Choice::Accept } else { Choice::Reject }) { return false; }
            relays
        };
        self.changed.notify_waiters();
        if accept {
            for relay in relays {
                let room = self.clone();
                tokio::spawn(async move { room.save_relay(relay).await; });
            }
        }
        true
    }

    pub async fn add(&self, paths: Vec<PathBuf>) -> Result<Value, String> {
        for path in paths {
            if self.stop.is_cancelled() || self.state().files.len() >= MAX_FILES { break; }
            let file = tokio::task::spawn_blocking(move || {
                let (_, size, identity) = room::inspect(&path)?;
                let name = path.file_name()?.to_str()?.to_owned();
                Some(SharedFile { id: Uuid::new_v4(), name, size, time: room::millis(), path, identity })
            }).await.map_err(display)?;
            let Some(file) = file else { continue };
            let mut state = self.state();
            if state.files.len() < MAX_FILES && !state.files.values().any(|existing| existing.path == file.path) {
                state.files.insert(file.id, file);
            }
        }
        let files: Vec<_> = self.state().files.values().map(SharedFile::summary).collect();
        Ok(json!(files))
    }

    async fn route(self: Arc<Self>, request: Request<Incoming>, remote: IpAddr) -> Reply {
        if self.stop.is_cancelled()
            || header(&request, "host") != Some(self.host.as_str())
            || request.uri().query().is_some()
            || (self.started.elapsed() >= LIFETIME && self.state().members.is_empty())
        { return Err(Status::NOT_FOUND); }
        let Some(action) = request.uri().path().strip_prefix(&self.prefix) else { return Err(Status::NOT_FOUND); };
        match (request.method(), action) {
            (&Method::GET, "") => return Ok(respond(Status::OK, "text/html; charset=utf-8", Bytes::from_static(INDEX))),
            (&Method::GET, "page.js") => return Ok(respond(Status::OK, "application/javascript", Bytes::from_static(PAGE))),
            _ => {}
        }
        if request.method() == Method::POST && header(&request, "origin") != Some(self.origin.as_str()) {
            return Err(Status::FORBIDDEN);
        }
        let member = self.state().member(header(&request, "cookie"));
        if action == "pair" && request.method() == Method::POST {
            return self.pair(&request, member.is_some());
        }
        let member = member.ok_or(Status::UNAUTHORIZED)?;
        match (request.method(), action) {
            (&Method::GET, "room") => self.state().view(member),
            (&Method::GET, "files") => {
                let files: Vec<_> = self.state().files.values().map(SharedFile::summary).collect();
                Ok(json_response(Status::OK, json!(files)))
            }
            (&Method::GET, action) => {
                if let Some(raw) = action.strip_prefix("preview/") {
                    let id = Uuid::parse_str(raw).map_err(|_| Status::NOT_FOUND)?;
                    let state = self.state();
                    let preview = state.relays.get(&id).filter(|relay| relay.sender == member || relay.recipients.contains_key(&member))
                        .and_then(|relay| relay.preview.clone()).ok_or(Status::NOT_FOUND)?;
                    Ok(respond(Status::OK, "image/png", preview))
                } else {
                    let id = Uuid::parse_str(action).map_err(|_| Status::NOT_FOUND)?;
                    self.download(member, id).await
                }
            }
            (&Method::POST, "message") => {
                let text = body(request.into_body(), 8192).await?;
                if !self.state().message(member, &String::from_utf8_lossy(&text)) { return Err(Status::BAD_REQUEST); }
                Ok(empty(Status::NO_CONTENT))
            }
            (&Method::POST, "decision") => {
                let id = parse_id(header(&request, "x-file-id"))?;
                let choice = header(&request, "x-decision").and_then(Choice::parse).ok_or(Status::BAD_REQUEST)?;
                self.state().decide(member, id, choice)?;
                self.changed.notify_waiters();
                Ok(empty(Status::NO_CONTENT))
            }
            (&Method::POST, "offer") => self.offer(member, request.into_body(), remote).await,
            (&Method::POST, "upload") => self.upload(member, request).await,
            _ => Err(Status::NOT_FOUND),
        }
    }

    fn pair(&self, request: &Request<Incoming>, known: bool) -> Reply {
        if known { return Ok(empty(Status::NO_CONTENT)); }
        if self.started.elapsed() >= LIFETIME { return Err(Status::GONE); }
        let mut state = self.state();
        if state.count_members() >= self.max_members() { return Err(Status::CONFLICT); }
        if state.attempts >= 5 { return Err(Status::TOO_MANY_REQUESTS); }
        if header(request, "x-pair-code") != Some(self.code.as_str()) {
            state.attempts += 1;
            return Err(if state.attempts >= 5 { Status::TOO_MANY_REQUESTS } else { Status::FORBIDDEN });
        }
        if state.members.len() >= self.max_members() {
            if let Some(index) = state.members.values().position(|member| member.away) {
                state.members.shift_remove_index(index);
            }
        }
        let cookie = format!("llshare={}", secret::<32>().map_err(|_| Status::INTERNAL_SERVER_ERROR)?);
        let number = state.next_member;
        state.next_member += 1;
        state.members.insert(cookie.clone(), Member::new(number, header(request, "user-agent").unwrap_or_default()));
        let secure = if self.tls { "; Secure" } else { "" };
        let cookie = format!("{cookie}; HttpOnly; SameSite=Strict; Path={}{secure}", self.prefix);
        let mut response = empty(Status::NO_CONTENT);
        response.headers_mut().insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).expect("valid cookie"));
        Ok(response)
    }

    async fn offer(self: Arc<Self>, member: u32, incoming: Incoming, remote: IpAddr) -> Reply {
        let id = Uuid::new_v4();
        {
            let mut state = self.state();
            let client = state.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?;
            if client.requesting || client.uploading { return Err(Status::CONFLICT); }
            client.requesting = true;
        }
        let mut guard = OfferGuard { room: self.clone(), member, prompt: id, completed: false };
        self.state().clear_approved(member)?;
        let bytes = body(incoming, 3 * 1024 * 1024).await?;
        let batch: Vec<FileOffer> = serde_json::from_slice(&bytes).map_err(|_| Status::BAD_REQUEST)?;
        if batch.is_empty() || batch.len() > MAX_FILES { return Err(Status::PAYLOAD_TOO_LARGE); }
        let mut total = 0_u64;
        let mut entries = Vec::with_capacity(batch.len());
        for file in batch {
            if !valid_name(&file.name) { return Err(Status::BAD_REQUEST); }
            total = total.checked_add(file.size).filter(|size| *size <= MAX_BYTES).ok_or(Status::PAYLOAD_TOO_LARGE)?;
            let preview = file.pixels.and_then(thumbnail::encode);
            entries.push((file.name, file.size, preview));
        }
        let files: Vec<_> = entries.iter().map(|(name, size, preview)| {
            json!({ "name": name, "size": size, "preview": thumbnail::data_uri(preview.as_ref()) })
        }).collect();
        {
            let mut state = self.state();
            if total > state.remaining || state.uploads + entries.len() > MAX_FILES { return Err(Status::PAYLOAD_TOO_LARGE); }
            let others: BTreeMap<_, _> = state.members.values().filter(|client| !client.away && client.number != member)
                .map(|client| (client.number, Choice::Pending)).collect();
            let mut relays = Vec::new();
            if !others.is_empty() {
                if state.relays.len() + entries.len() > MAX_RELAYS { return Err(Status::TOO_MANY_REQUESTS); }
                for (name, size, preview) in &entries {
                    let file = Uuid::new_v4();
                    relays.push(file);
                    state.relays.insert(file, Relay {
                        id: file, name: name.clone(), size: *size, time: room::millis(), sender: member, recipients: others.clone(),
                        host: Choice::Pending, preview: preview.clone(), file: None, saving: false, saved: false, save_failed: false,
                        published_file: None,
                    });
                }
            }
            let offer = json!({ "id": id, "kind": "receive", "alias": "Phone browser", "number": member,
                "ip": remote, "peerId": format!("web-room:{}", self.id), "total": total, "files": files });
            state.prompts.insert(id, Prompt { offer, created: Instant::now(), host: Choice::Pending, relays, answered_http: false });
        }
        let selected = loop {
            let changed = self.changed.notified();
            {
                let state = self.state();
                let offer = state.prompts.get(&id).ok_or(Status::GONE)?;
                if let Some(selected) = room::decision(offer, &state, entries.len()) { break selected; }
            }
            tokio::select! {
                _ = self.stop.cancelled() => return Err(Status::GONE),
                _ = changed => {}
            }
        };
        if !selected.iter().any(|value| *value) { return Err(Status::FORBIDDEN); }
        let mut state = self.state();
        let prompt = state.prompts.get_mut(&id).ok_or(Status::GONE)?;
        prompt.answered_http = true;
        let host_pending = prompt.host == Choice::Pending;
        let relays = prompt.relays.clone();
        let mut tokens = Vec::with_capacity(entries.len());
        for (index, (name, size, _)) in entries.into_iter().enumerate() {
            let relay = relays.get(index).copied();
            if selected[index] {
                let token = Uuid::new_v4();
                state.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?.approved.insert(token, Approved { name, size, relay });
                tokens.push(Some(token));
            } else {
                if let Some(relay) = relay { state.relays.shift_remove(&relay); }
                tokens.push(None);
            }
        }
        if !host_pending { state.prompts.remove(&id); }
        guard.completed = true;
        Ok(json_response(Status::OK, json!(tokens)))
    }

    async fn upload(self: Arc<Self>, member: u32, request: Request<Incoming>) -> Reply {
        let token = parse_id(header(&request, "x-upload-token"))?;
        let name = percent_encoding::percent_decode_str(header(&request, "x-file-name").unwrap_or_default())
            .decode_utf8().map_err(|_| Status::BAD_REQUEST)?.into_owned();
        let size = header(&request, "x-file-size").and_then(|value| value.parse::<u64>().ok()).ok_or(Status::BAD_REQUEST)?;
        if !valid_name(&name) { return Err(Status::BAD_REQUEST); }
        let approval = self.state().claim_upload(member, token, &name, size)?;
        let mut guard = UploadGuard { room: self.clone(), member, approval: approval.clone(), saved: false };
        let (root, target) = match approval.relay {
            Some(relay) => (self.staging.0.clone(), relay.to_string()),
            None => (self.receiver.directory(), name.clone()),
        };
        if incoming_disk::free_bytes(&root).unwrap_or(0) < size { return Err(Status::INSUFFICIENT_STORAGE); }
        let result = tokio::time::timeout(LIFETIME, incoming_disk::receive(
            &root, Upload { name: &target, size, sha256: None, stream_digest: false },
            request.into_body(), &self.stop, |_| {},
        )).await.map_err(|_| Status::REQUEST_TIMEOUT)?.map_err(upload_error)?;
        if let Some(id) = approval.relay {
            let identity = result.disk_identity.ok_or(Status::INTERNAL_SERVER_ERROR)?;
            {
                let mut state = self.state();
                let relay = state.relays.get_mut(&id).ok_or(Status::GONE)?;
                relay.file = Some(SharedFile { path: result.path, id, name: name.clone(), size, identity, time: relay.time });
            }
            guard.saved = true;
            self.save_relay(id).await;
        } else {
            let id = Uuid::new_v4();
            self.persist(id, Some(result.path), result.disk_identity, name.clone(), size, member, false).await?;
            self.state().local_files.push(json!({
                "id": id, "name": name, "size": size, "sender": member, "time": room::millis(),
                "host": true, "saved": true, "ready": true,
            }));
            guard.saved = true;
        }
        Ok(empty(Status::CREATED))
    }

    pub async fn retry_save(&self, id: Uuid) -> bool {
        if !self.state().relays.get(&id).is_some_and(|relay| relay.save_failed) {
            return false;
        }
        self.save_relay(id).await
    }

    async fn save_relay(&self, id: Uuid) -> bool {
        let (file, sender, published_file) = {
            let mut state = self.state();
            let Some(relay) = state.relays.get_mut(&id) else { return false };
            if relay.host != Choice::Accept || relay.saving || relay.saved { return false; }
            let Some(file) = relay.file.clone() else { return false };
            relay.saving = true;
            (file, relay.sender, relay.published_file.clone())
        };
        let record = async {
            let size = file.size;
            let (path, identity) = match published_file {
                Some(published) => published,
                None => {
                    let source = tokio::task::spawn_blocking(move || {
                        room::inspect(&file.path).filter(|(_, disk_size, identity)| *disk_size == size && *identity == file.identity)
                            .map(|(file, _, _)| file)
                    }).await.map_err(display)?.ok_or("The shared file changed")?;
                    use futures_util::TryStreamExt;
                    let body = StreamBody::new(ReaderStream::new(tokio::fs::File::from_std(source)).map_ok(Frame::data));
                    let inbox = self.receiver.directory();
                    let result = incoming_disk::receive(&inbox, Upload { name: &file.name, size, sha256: None, stream_digest: false },
                        std::pin::pin!(body), &self.stop, |_| {}).await.map_err(display)?;
                    let published = (result.path, result.disk_identity);
                    if let Some(relay) = self.state().relays.get_mut(&id) {
                        relay.published_file = Some(published.clone());
                    }
                    published
                }
            };
            self.persist(id, Some(path), identity, file.name, size, sender, false).await.map_err(display)
        }.await;
        if let Some(relay) = self.state().relays.get_mut(&id) {
            relay.saving = false;
            relay.saved = record.is_ok();
            relay.save_failed = record.is_err();
        }
        record.is_ok()
    }

    async fn download(self: Arc<Self>, member: u32, id: Uuid) -> Reply {
        let (file, relay) = {
            let mut state = self.state();
            let value = if let Some(file) = state.files.get(&id) {
                if state.by_number(member).and_then(|client| client.choices.get(&id)) != Some(&Choice::Accept) {
                    return Err(Status::FORBIDDEN);
                }
                (file.clone(), false)
            } else {
                let relay = state.relays.get(&id).ok_or(Status::NOT_FOUND)?;
                if relay.recipients.get(&member) != Some(&Choice::Accept) { return Err(Status::FORBIDDEN); }
                (relay.file.clone().ok_or(Status::CONFLICT)?, true)
            };
            state.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?.downloading += 1;
            value
        };
        let guard = DownloadGuard(self.clone(), member);
        let path = file.path.clone();
        let (input, size, identity) = tokio::task::spawn_blocking(move || room::inspect(&path))
            .await.map_err(|_| Status::GONE)?.ok_or(Status::GONE)?;
        if file.identity != identity || file.size != size { return Err(Status::GONE); }
        let filename = percent_encoding::utf8_percent_encode(&file.name, percent_encoding::NON_ALPHANUMERIC).to_string();
        let name = file.name;
        let path = (!relay).then_some(file.path);
        let id = Uuid::new_v4();
        let content = if size == 0 {
            self.persist(id, path, None, name, size, member, true).await?;
            drop(guard);
            full(Bytes::new())
        } else {
            let state = (tokio::fs::File::from_std(input), size, Some((guard, path, name)));
            let frames = stream::unfold(state, move |(mut input, remaining, context)| async move {
                let (guard, path, name) = context?;
                let length = remaining.min(256 * 1024) as usize;
                let mut buffer = vec![0; length];
                if let Err(error) = input.read_exact(&mut buffer).await {
                    return Some((Err(error), (input, 0, None)));
                }
                let remaining = remaining - length as u64;
                let context = if remaining == 0 {
                    let _ = guard.0.persist(id, path, None, name, size, member, true).await;
                    None
                } else { Some((guard, path, name)) };
                Some((Ok(Frame::data(Bytes::from(buffer))), (input, remaining, context)))
            });
            StreamBody::new(frames).boxed_unsync()
        };
        let mut response = Response::new(content);
        let fields = response.headers_mut();
        fields.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
        fields.insert(header::CONTENT_LENGTH, HeaderValue::from_str(&size.to_string()).expect("valid length"));
        fields.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("attachment; filename*=UTF-8''{filename}")).expect("valid filename"));
        Ok(response)
    }

    async fn persist(&self, id: Uuid, path: Option<PathBuf>, identity: Option<String>, name: String, size: u64, member: u32, outgoing: bool) -> Result<(), Status> {
        self.receiver.save_browser_record(json!({
            "id": id, "roomId": self.id, "peerId": "web:browser", "name": name, "path": path, "size": size, "diskIdentity": identity,
            "sender": if outgoing { None } else { Some(member) }, "recipient": if outgoing { Some(member) } else { None },
            "bytes": size, "direction": if outgoing { "outgoing" } else { "incoming" },
            "status": if outgoing { "delivered" } else { "received" }, "startedAt": room::millis(),
        })).await.map_err(|_| Status::INTERNAL_SERVER_ERROR)
    }
}

struct TempDirectory(PathBuf);

impl TempDirectory {
    fn new(cache: &Path, id: Uuid) -> std::io::Result<Self> {
        fs::create_dir_all(cache)?;
        let path = cache.canonicalize()?.join(format!("browser-room-{id}"));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for TempDirectory {
    fn drop(&mut self) {
        if self.0.canonicalize().is_ok_and(|resolved| resolved == self.0) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn upload_error(error: Failure) -> Status {
    match error {
        Failure::Integrity => Status::BAD_REQUEST,
        Failure::Cancelled => Status::GONE,
        Failure::Timeout => Status::REQUEST_TIMEOUT,
        Failure::Io(_) => Status::INTERNAL_SERVER_ERROR,
    }
}

fn valid_name(name: &str) -> bool {
    !name.contains('/') && !name.eq_ignore_ascii_case(".locallink-partials") && crate::file_send::valid_relative(name)
}

fn parse_id(value: Option<&str>) -> Result<Uuid, Status> {
    value.and_then(|value| Uuid::parse_str(value).ok()).ok_or(Status::BAD_REQUEST)
}

fn header<'a>(request: &'a Request<Incoming>, name: &str) -> Option<&'a str> {
    request.headers().get(name)?.to_str().ok()
}

async fn body(input: Incoming, limit: usize) -> Result<Bytes, Status> {
    tokio::time::timeout(LIFETIME, Limited::new(input, limit).collect()).await
        .map_err(|_| Status::REQUEST_TIMEOUT)?
        .map(|data| data.to_bytes()).map_err(|_| Status::PAYLOAD_TOO_LARGE)
}

fn fill(bytes: &mut [u8]) -> Result<(), String> {
    SystemRandom::new().fill(bytes).map_err(|_| "Could not create browser sharing secrets".to_owned())
}

fn secret<const N: usize>() -> Result<String, String> {
    let mut bytes = [0_u8; N];
    fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn pin() -> Result<String, String> {
    loop {
        let mut bytes = [0_u8; 4];
        fill(&mut bytes)?;
        let number = u32::from_le_bytes(bytes);
        if number < 4_294_000_000 { return Ok(format!("{:06}", number % 1_000_000)); }
    }
}

fn full(bytes: Bytes) -> Body { Full::new(bytes).map_err(std::io::Error::other).boxed_unsync() }

fn empty(status: Status) -> Response<Body> {
    let mut response = Response::new(full(Bytes::new()));
    *response.status_mut() = status;
    response
}

fn respond(status: Status, mime: &'static str, data: Bytes) -> Response<Body> {
    let mut response = Response::new(full(data));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    response
}

fn json_response(status: Status, value: Value) -> Response<Body> {
    respond(status, "application/json", value.to_string().into())
}

fn display(error: impl std::fmt::Display) -> String { error.to_string() }
