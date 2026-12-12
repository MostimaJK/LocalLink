use super::{Reply, Status, APPROVAL, MAX_BYTES, MAX_FILES};
use bytes::Bytes;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Choice { Pending, Accept, Reject }

impl Choice {
    pub fn parse(value: &str) -> Option<Self> {
        match value { "accept" => Some(Self::Accept), "reject" => Some(Self::Reject), _ => None }
    }

    pub fn label(self) -> &'static str {
        match self { Self::Pending => "pending", Self::Accept => "accept", Self::Reject => "reject" }
    }
}

#[derive(Deserialize)]
pub struct FileOffer {
    pub name: String,
    pub size: u64,
    pub pixels: Option<super::thumbnail::Pixels>,
}

#[derive(Clone)]
pub struct SharedFile {
    pub id: Uuid,
    pub name: String,
    pub size: u64,
    pub time: u64,
    pub path: PathBuf,
    pub identity: String,
}

impl SharedFile {
    pub fn summary(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "size": self.size, "time": self.time, "hasPreview": false })
    }
}

pub struct Relay {
    pub id: Uuid,
    pub name: String,
    pub size: u64,
    pub time: u64,
    pub sender: u32,
    pub recipients: BTreeMap<u32, Choice>,
    pub host: Choice,
    pub preview: Option<Bytes>,
    pub file: Option<SharedFile>,
    pub saving: bool,
    pub saved: bool,
    pub save_failed: bool,
    pub published_file: Option<(PathBuf, Option<String>)>,
}

impl Relay {
    pub fn summary(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "size": self.size, "sender": self.sender, "time": self.time,
            "ready": self.file.is_some(), "saved": self.saved, "saveFailed": self.save_failed,
            "host": self.host == Choice::Accept,
        })
    }

    pub fn view(&self, member: u32) -> Option<Value> {
        let decision = if self.sender == member { "sent" } else { self.recipients.get(&member)?.label() };
        let mut summary = self.summary();
        summary["decision"] = json!(decision);
        summary["hasPreview"] = json!(self.preview.is_some());
        Some(summary)
    }
}

#[derive(Clone)]
pub struct Approved {
    pub name: String,
    pub size: u64,
    pub relay: Option<Uuid>,
}

pub struct Member {
    pub number: u32,
    pub platform: &'static str,
    pub seen: Instant,
    pub away: bool,
    pub requesting: bool,
    pub uploading: bool,
    pub downloading: usize,
    pub choices: HashMap<Uuid, Choice>,
    pub approved: HashMap<Uuid, Approved>,
}

impl Member {
    pub fn new(number: u32, agent: &str) -> Self {
        let agent = agent.to_ascii_lowercase();
        let platform = if agent.contains("iphone") { "iPhone" }
            else if agent.contains("ipad") { "iPad" }
            else if agent.contains("android") { "Android" } else { "Browser" };
        Self { number, platform, seen: Instant::now(), away: false, requesting: false, uploading: false,
            downloading: 0, choices: HashMap::new(), approved: HashMap::new() }
    }
}

pub struct Prompt {
    pub offer: Value,
    pub created: Instant,
    pub host: Choice,
    pub relays: Vec<Uuid>,
    pub answered_http: bool,
}

pub struct State {
    pub members: IndexMap<String, Member>,
    pub files: IndexMap<Uuid, SharedFile>,
    pub relays: IndexMap<Uuid, Relay>,
    pub local_files: Vec<Value>,
    pub messages: VecDeque<Value>,
    pub prompts: HashMap<Uuid, Prompt>,
    pub next_member: u32,
    pub attempts: u8,
    pub remaining: u64,
    pub uploads: usize,
}

impl Default for State {
    fn default() -> Self {
        Self { members: IndexMap::new(), files: IndexMap::new(), relays: IndexMap::new(),
            local_files: Vec::new(), messages: VecDeque::new(), prompts: HashMap::new(),
            next_member: 1, attempts: 0, remaining: MAX_BYTES, uploads: 0 }
    }
}

impl State {
    pub fn count_members(&self) -> usize {
        self.members.values().filter(|member| !member.away).count()
    }

    pub fn member(&mut self, cookie: Option<&str>) -> Option<u32> {
        let member = cookie?.split(';').find_map(|part| self.members.get(part.trim()).map(|member| member.number))?;
        let client = self.by_number_mut(member)?;
        client.away = false;
        client.seen = Instant::now();
        Some(member)
    }

    pub fn by_number_mut(&mut self, number: u32) -> Option<&mut Member> {
        self.members.values_mut().find(|member| member.number == number)
    }

    pub fn by_number(&self, number: u32) -> Option<&Member> {
        self.members.values().find(|member| member.number == number)
    }

    pub fn message(&mut self, sender: u32, text: &str) -> bool {
        if text.trim().is_empty() || text.len() > 8192 { return false; }
        self.messages.push_back(json!({ "id": Uuid::new_v4(), "sender": sender, "text": text.trim(), "time": millis() }));
        if self.messages.len() > 120 { self.messages.pop_front(); }
        true
    }

    pub fn view(&self, member: u32) -> Reply {
        let Some(client) = self.by_number(member) else { return Err(Status::UNAUTHORIZED) };
        let local = self.local_files.iter().filter(|file| file["sender"] == member).map(|file| {
            let mut file = file.clone();
            file["decision"] = json!("sent");
            file
        });
        let hosted = self.files.values().map(|file| {
            let mut info = file.summary();
            info["sender"] = json!(0);
            info["ready"] = json!(true);
            info["decision"] = json!(client.choices.get(&file.id).copied().unwrap_or(Choice::Pending).label());
            info
        });
        let relayed = self.relays.values().filter_map(|relay| relay.view(member));
        let files: Vec<_> = local.chain(hosted).chain(relayed).collect();
        Ok(super::json_response(Status::OK, json!({
            "me": member, "members": self.count_members() + 1, "files": files, "messages": self.messages,
        })))
    }

    pub fn decide(&mut self, member: u32, id: Uuid, choice: Choice) -> Result<(), Status> {
        if self.files.contains_key(&id) {
            let client = self.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?;
            if client.choices.contains_key(&id) { return Err(Status::CONFLICT); }
            client.choices.insert(id, choice);
            return Ok(());
        }
        let relay = self.relays.get_mut(&id).ok_or(Status::CONFLICT)?;
        let enrolled = relay.recipients.get_mut(&member).filter(|answer| **answer == Choice::Pending)
            .ok_or(Status::CONFLICT)?;
        *enrolled = choice;
        Ok(())
    }

    pub fn host_decision(&mut self, id: Uuid, choice: Choice) -> bool {
        let Some(offer) = self.prompts.get_mut(&id) else { return false };
        if offer.host != Choice::Pending { return false; }
        offer.host = choice;
        for relay in &offer.relays {
            if let Some(relay) = self.relays.get_mut(relay) { relay.host = choice; }
        }
        if offer.answered_http {
            self.prompts.remove(&id);
        }
        true
    }

    pub fn tick(&mut self, receipt_limit: Option<Duration>) {
        let mut gone = Vec::new();
        for member in self.members.values_mut() {
            if !member.away && !member.uploading && member.downloading == 0 && member.seen.elapsed() > APPROVAL {
                member.away = true;
                gone.push(member.number);
            }
        }
        for relay in self.relays.values_mut() {
            for member in &gone {
                if relay.recipients.get(member) == Some(&Choice::Pending) { relay.recipients.insert(*member, Choice::Reject); }
            }
        }
        let mut expired = Vec::new();
        for (id, offer) in &self.prompts {
            let receipt_expired = receipt_limit.is_some_and(|limit| offer.created.elapsed() >= limit);
            if offer.host == Choice::Pending && (offer.created.elapsed() >= APPROVAL || receipt_expired) {
                expired.push(*id);
            }
            if receipt_expired {
                for relay in &offer.relays {
                    if let Some(relay) = self.relays.get_mut(relay) {
                        relay.recipients.values_mut().filter(|choice| **choice == Choice::Pending)
                            .for_each(|choice| *choice = Choice::Reject);
                    }
                }
            }
        }
        for id in expired { self.host_decision(id, Choice::Reject); }
    }

    pub fn clear_approved(&mut self, member: u32) -> Result<(), Status> {
        let client = self.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?;
        let approved = std::mem::take(&mut client.approved);
        for file in approved.into_values() {
            if let Some(id) = file.relay { self.relays.shift_remove(&id); }
        }
        Ok(())
    }

    pub fn claim_upload(&mut self, member: u32, token: Uuid, name: &str, size: u64) -> Result<Approved, Status> {
        if size > self.remaining || self.uploads >= MAX_FILES { return Err(Status::PAYLOAD_TOO_LARGE); }
        let client = self.by_number_mut(member).ok_or(Status::UNAUTHORIZED)?;
        if client.uploading { return Err(Status::CONFLICT); }
        if !client.approved.get(&token).is_some_and(|file| file.name == name && file.size == size) {
            return Err(Status::FORBIDDEN);
        }
        let file = client.approved.remove(&token).expect("matched token");
        client.uploading = true;
        self.remaining -= size;
        self.uploads += 1;
        Ok(file)
    }
}

pub fn millis() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn inspect(path: &Path) -> Option<(std::fs::File, u64, String)> {
    let file = crate::file_send::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let identity = crate::file_send::disk_identity(&file, size)?;
    Some((file, size, identity))
}

pub struct OfferGuard {
    pub room: Arc<super::Room>,
    pub member: u32,
    pub prompt: Uuid,
    pub completed: bool,
}

impl Drop for OfferGuard {
    fn drop(&mut self) {
        let mut state = self.room.state();
        if let Some(client) = state.by_number_mut(self.member) { client.requesting = false; }
        if !self.completed {
            if let Some(offer) = state.prompts.remove(&self.prompt) {
                for relay in offer.relays { state.relays.shift_remove(&relay); }
            }
        }
    }
}

pub struct UploadGuard {
    pub room: Arc<super::Room>,
    pub member: u32,
    pub approval: Approved,
    pub saved: bool,
}

impl Drop for UploadGuard {
    fn drop(&mut self) {
        let mut state = self.room.state();
        if let Some(client) = state.by_number_mut(self.member) {
            client.uploading = false;
            client.seen = Instant::now();
        }
        if !self.saved {
            state.remaining += self.approval.size;
            state.uploads -= 1;
            if let Some(relay) = self.approval.relay { state.relays.shift_remove(&relay); }
        }
    }
}

pub struct DownloadGuard(pub Arc<super::Room>, pub u32);

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        if let Some(client) = self.0.state().by_number_mut(self.1) {
            client.downloading = client.downloading.saturating_sub(1);
            client.seen = Instant::now();
        }
    }
}

pub fn decision(offer: &Prompt, state: &MutexGuard<'_, State>, count: usize) -> Option<Vec<bool>> {
    if offer.relays.is_empty() {
        return (offer.host != Choice::Pending).then(|| vec![offer.host == Choice::Accept; count]);
    }
    let recipients: Vec<_> = offer.relays.iter().map(|id| {
        let relay = &state.relays[id];
        (relay.recipients.values().any(|choice| *choice == Choice::Accept),
            relay.recipients.values().any(|choice| *choice == Choice::Pending))
    }).collect();
    match offer.host {
        Choice::Pending if !recipients.iter().all(|(accepted, _)| *accepted) => None,
        Choice::Reject if recipients.iter().any(|(accepted, pending)| !accepted && *pending) => None,
        _ => Some(recipients.into_iter().map(|(accepted, _)| offer.host == Choice::Accept || accepted).collect()),
    }
}
