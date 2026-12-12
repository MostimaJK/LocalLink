use crate::{file_send::Target, identity::Identity, incoming::Receiver};
use if_addrs::{IfAddr, Interface};
use indexmap::IndexMap;
use localsend::model::discovery::ProtocolType;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const ROUTE_LIFETIME: Duration = Duration::from_secs(45);
const ONLINE_LIFETIME: Duration = Duration::from_secs(120);
const ROUTE_PROBE: Duration = Duration::from_millis(1500);

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    clipboard: Option<u8>,
    receipts: Option<u8>,
    messages: Option<u8>,
    speed_test: Option<u8>,
    stream_digest: Option<u8>,
}

impl Capabilities {
    fn local_link(&self) -> bool {
        [self.clipboard, self.receipts, self.messages, self.speed_test, self.stream_digest]
            .contains(&Some(1))
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnnouncedPeer {
    alias: String,
    version: String,
    device_type: Option<String>,
    device_model: Option<String>,
    fingerprint: String,
    protocol: String,
    port: u16,
    #[serde(default)]
    locallink: Option<Capabilities>,
}

#[derive(Deserialize)]
struct Observation {
    ip: IpAddr,
    info: AnnouncedPeer,
}

#[derive(Clone)]
struct Endpoint {
    ip: IpAddr,
    info: AnnouncedPeer,
    seen: Instant,
}

struct Peer {
    latest: Endpoint,
    endpoints: HashMap<IpAddr, Endpoint>,
    manual: Option<Endpoint>,
}

pub struct Peers {
    own: String,
    entries: Mutex<IndexMap<String, Peer>>,
}

impl Peers {
    pub fn new(own: String) -> Self {
        Self { own, entries: Mutex::new(IndexMap::new()) }
    }

    pub fn observe(&self, data: Value, manual: bool) -> Option<String> {
        let Observation { ip, mut info } = serde_json::from_value(data).ok()?;
        info.fingerprint = info.fingerprint.replace(':', "").to_ascii_lowercase();
        if info.alias.encode_utf16().count() > 100 || !info.version.starts_with("2.")
            || !matches!(info.protocol.as_str(), "http" | "https") || info.port == 0
            || info.fingerprint.is_empty() || info.fingerprint.len() > 128 || info.fingerprint == self.own
        {
            return None;
        }
        let id = format!("localsend:{}", info.fingerprint);
        let endpoint = Endpoint { ip, info, seen: Instant::now() };
        let mut entries = self.entries.lock().ok()?;
        entries.retain(|_, peer| peer.manual.is_some() || peer.latest.seen.elapsed() < ONLINE_LIFETIME);
        let peer = entries.entry(id.clone()).or_insert_with(|| Peer {
            latest: endpoint.clone(), endpoints: HashMap::new(), manual: None,
        });
        peer.latest = endpoint.clone();
        peer.endpoints.retain(|_, route| route.seen.elapsed() < ROUTE_LIFETIME);
        peer.endpoints.insert(ip, endpoint.clone());
        if manual {
            peer.manual = Some(endpoint);
        }
        Some(id)
    }

    pub fn snapshot(&self, receiver: &Receiver) -> Result<Vec<Value>, String> {
        let visible: Vec<_> = self.entries.lock().map_err(display)?.iter()
            .filter(|(_, peer)| peer.latest.seen.elapsed() < ONLINE_LIFETIME)
            .map(|(id, peer)| (id.clone(), peer.latest.clone(), peer.manual.is_some())).collect();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        visible.into_iter().map(|(id, peer, manual)| {
            let local_link = peer.info.locallink.as_ref().is_some_and(Capabilities::local_link);
            Ok(json!({
                "userId": id, "username": peer.info.alias, "ip": peer.ip, "transport": "localsend",
                "status": "online", "usertag": "LocalSend", "manualEndpoint": manual,
                "nearby": peer.seen.elapsed() < ROUTE_LIFETIME,
                "lastSeen": now.saturating_sub(peer.seen.elapsed()).as_millis() as u64,
                "deviceType": peer.info.device_type, "deviceModel": peer.info.device_model,
                "localLinkClient": local_link, "trust": receiver.trust(&id)?,
            }))
        }).collect()
    }

    pub fn paired_online(&self, receiver: &Receiver) -> Result<Vec<Value>, String> {
        let online: Vec<_> = self.entries.lock().map_err(display)?.iter()
            .filter(|(_, peer)| peer.latest.info.protocol == "https" && peer.latest.seen.elapsed() < Duration::from_secs(45))
            .map(|(id, peer)| (id.clone(), peer.latest.info.alias.clone())).collect();
        let mut eligible = Vec::new();
        for (id, alias) in online {
            if receiver.trust(&id)?["paired"] == true {
                eligible.push(json!({ "id": id, "alias": alias }));
            }
        }
        Ok(eligible)
    }

    pub async fn target(&self, peer_id: &str, identity: &Identity, info: &Value) -> Result<Target, String> {
        let (latest, manual, mut endpoints) = {
            let entries = self.entries.lock().map_err(display)?;
            let peer = entries.get(peer_id).ok_or("Device is no longer nearby")?;
            (peer.latest.clone(), peer.manual.clone(), peer.endpoints.values().cloned().collect::<Vec<_>>())
        };
        if latest.info.protocol != "https" {
            return Err("This preview can send to HTTPS peers only".to_owned());
        }

        endpoints.retain(|endpoint| endpoint.info.protocol == "https" && endpoint.seen.elapsed() < ROUTE_LIFETIME);
        endpoints.sort_by_key(|endpoint| std::cmp::Reverse(endpoint.seen));
        let interfaces = tokio::task::spawn_blocking(if_addrs::get_if_addrs).await.map_err(display)?.map_err(display)?;
        let mut routes = candidates(&endpoints, &interfaces);
        if routes.len() == 1 {
            return Ok(routes.remove(0));
        }
        if !routes.is_empty() {
            for route in routes {
                if known_route(&route, identity, info, ROUTE_PROBE).await {
                    return Ok(route);
                }
            }
            return Err("No reachable transfer route".to_owned());
        }
        if latest.seen.elapsed() < ROUTE_LIFETIME {
            return Ok(target(&latest, None));
        }
        let manual = manual.ok_or("Device is no longer nearby")?;
        let route = target(&manual, None);
        if known_route(&route, identity, info, Duration::from_millis(3500)).await {
            return Ok(route);
        }
        Err("Device is no longer nearby".to_owned())
    }
}

fn candidates(endpoints: &[Endpoint], interfaces: &[Interface]) -> Vec<Target> {
    let mut routes = Vec::new();
    for endpoint in endpoints {
        let IpAddr::V4(remote) = endpoint.ip else { continue };
        for interface in interfaces {
            let IfAddr::V4(local) = &interface.addr else { continue };
            if on_link(remote, local.ip, local.netmask) {
                routes.push(target(endpoint, Some((local.ip, &interface.name))));
            }
        }
    }
    routes
}

fn on_link(remote: Ipv4Addr, local: Ipv4Addr, netmask: Ipv4Addr) -> bool {
    ((u32::from(remote) ^ u32::from(local)) & u32::from(netmask)) == 0
}

fn target(endpoint: &Endpoint, route: Option<(Ipv4Addr, &str)>) -> Target {
    let capabilities = endpoint.info.locallink.as_ref();
    let mut label = route.map(|(_, name)| name.to_owned());
    if let Some(name) = &label {
        let lower = name.to_ascii_lowercase();
        if lower.contains("wi-fi") || lower.contains("wifi") || lower.contains("wlan") {
            label = Some("Wi-Fi".to_owned());
        }
    }
    Target {
        ip: endpoint.ip, port: endpoint.info.port, fingerprint: endpoint.info.fingerprint.clone(),
        alias: endpoint.info.alias.clone(), local_address: route.map(|(ip, _)| IpAddr::V4(ip)),
        route_label: label,
        stream_digest: capabilities.is_some_and(|caps| caps.stream_digest == Some(1)),
        receipts: capabilities.is_some_and(|caps| caps.receipts == Some(1)),
        messages: capabilities.is_some_and(|caps| caps.messages == Some(1)),
    }
}

async fn known_route(target: &Target, identity: &Identity, info: &Value, timeout: Duration) -> bool {
    let Ok(client) = target.client(identity) else { return false; };
    matches!(tokio::time::timeout(
        timeout, client.register_payload::<_, Value>(ProtocolType::Https, &target.ip.to_string(), target.port, info),
    ).await, Ok(Ok(response)) if response.cert_fingerprint.as_deref().is_some_and(|fingerprint| {
        fingerprint.eq_ignore_ascii_case(&target.fingerprint)
    }))
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_uses_the_interface_netmask_and_accepts_loopback() {
        assert!(on_link("192.168.50.10".parse().unwrap(), "192.168.50.4".parse().unwrap(), "255.255.255.0".parse().unwrap()));
        assert!(!on_link("192.168.51.10".parse().unwrap(), "192.168.50.4".parse().unwrap(), "255.255.255.0".parse().unwrap()));
        assert!(on_link(Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST, "255.0.0.0".parse().unwrap()));
    }
}
