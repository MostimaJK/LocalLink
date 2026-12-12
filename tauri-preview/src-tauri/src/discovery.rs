use crate::{identity::Identity, registration};
use localsend::{
    model::discovery::MulticastMessageV2,
    multicast::{self, MulticastConfig, MulticastDevice, MulticastEvent, MulticastHandle},
    util::interface::InterfaceFilter,
};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeSet, HashMap},
    net::{IpAddr, Ipv4Addr, SocketAddrV4},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinSet,
    time::{self, MissedTickBehavior},
};

const BEACON_PERIOD: Duration = Duration::from_secs(10);
const MIN_REPLY_INTERVAL: Duration = Duration::from_millis(100);
const MAX_IN_FLIGHT: usize = 8;
const MAX_RECENT_PEERS: usize = 128;

pub struct Discovery {
    refresh: mpsc::Sender<()>,
    stop: watch::Sender<bool>,
    warning: Arc<Mutex<Option<String>>>,
}

pub struct Service {
    port: u16,
    refresh: mpsc::Receiver<()>,
    stop: watch::Receiver<bool>,
    warning: Arc<Mutex<Option<String>>>,
}

impl Discovery {
    pub fn new() -> (Self, Service) {
        let (refresh, requests) = mpsc::channel(1);
        let (stop, stopped) = watch::channel(false);
        let warning = Arc::new(Mutex::new(None));
        let service = Service { port: multicast::DEFAULT_PORT, refresh: requests, stop: stopped, warning: warning.clone() };
        (Self { refresh, stop, warning }, service)
    }

    pub fn refresh(&self) -> Result<(), String> {
        match self.refresh.try_send(()) {
            Ok(()) | Err(mpsc::error::TrySendError::Full(())) => Ok(()),
            Err(mpsc::error::TrySendError::Closed(())) => Err(self.warning().unwrap_or_else(|| "Device discovery stopped".to_owned())),
        }
    }

    pub fn warning(&self) -> Option<String> {
        self.warning.lock().ok()?.clone()
    }

    pub fn stop(&self) {
        let _ = self.stop.send(true);
    }
}

struct Sockets {
    handle: MulticastHandle,
    stop: oneshot::Sender<()>,
    events: mpsc::Receiver<MulticastEvent>,
    interfaces: BTreeSet<Ipv4Addr>,
}

impl Sockets {
    async fn bind(port: u16, device: &MulticastDevice, caps: Option<Value>, interfaces: BTreeSet<Ipv4Addr>) -> Result<Self, String> {
        let (tx, events) = mpsc::channel(64);
        let (stop, stop_rx) = oneshot::channel();
        let config = MulticastConfig {
            group: multicast::DEFAULT_MULTICAST_GROUP,
            group_v6: None,
            port,
            interface_filter: InterfaceFilter::default(),
            device: device.clone(),
            event_tx: tx,
        };
        let handle = multicast::start_with_locallink(config, caps, stop_rx)
            .await
            .map_err(|error| error.to_string())?;
        Ok(Self { handle, stop, events, interfaces })
    }

    async fn close(self) {
        let _ = self.stop.send(());
        self.handle.wait_stopped().await;
    }
}

impl Service {
    pub fn set_warning(&self, message: Option<String>) {
        if let Ok(mut warning) = self.warning.lock() {
            *warning = message;
        }
    }

    pub async fn run(mut self, identity: Identity, info: Value, outbound: mpsc::Sender<Value>) {
        let packet = match serde_json::from_value::<MulticastMessageV2>(info.clone()) {
            Ok(packet) => packet,
            Err(error) => {
                self.set_warning(Some(format!("Could not start network discovery: {error}")));
                return;
            }
        };
        if identity.fingerprint().ok().as_deref() != Some(packet.fingerprint.as_str()) {
            self.set_warning(Some("The transfer service is using a different device identity".to_owned()));
            return;
        }
        let device = MulticastDevice {
            alias: packet.alias, version: packet.version, device_model: packet.device_model,
            device_type: packet.device_type, fingerprint: packet.fingerprint, port: packet.port,
            protocol: packet.protocol, download: packet.download,
        };
        let caps = capabilities(&info);
        let identity = Arc::new(identity);
        let info = Arc::new(info);
        let mut sockets = None;
        let mut recently_dialed = HashMap::new();
        let mut requests = JoinSet::new();
        let mut last_udp_reply: Option<Instant> = None;
        let mut beacon = time::interval(BEACON_PERIOD);
        beacon.set_missed_tick_behavior(MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                _ = self.stop.changed() => break,
                _ = outbound.closed() => break,
                request = self.refresh.recv() => {
                    if request.is_none() { break; }
                    self.announce(&mut sockets, &device, caps.clone()).await;
                }
                _ = beacon.tick() => self.announce(&mut sockets, &device, caps.clone()).await,
                _ = requests.join_next(), if !requests.is_empty() => {}
                event = receive(&mut sockets) => match event {
                    Some(MulticastEvent::Discovered { ip: IpAddr::V4(ip), message, payload, .. }) => {
                        let Some(peer) = peer_data(ip, &message, &payload) else { continue };
                        let _ = outbound.try_send(peer);
                        if payload["announce"].as_bool() != Some(true) {
                            continue;
                        }

                        // LocalLink 1.2.3 listens for this compatibility response.
                        if last_udp_reply.is_none_or(|when| when.elapsed() >= MIN_REPLY_INTERVAL) {
                            if let Some(sockets) = &sockets {
                                sockets.handle.send_announcement(false).await;
                                last_udp_reply = Some(Instant::now());
                            }
                        }

                        // Standard LocalSend expects a unicast register request. Keep the
                        // queue bounded and coalesce a burst from the same endpoint.
                        let endpoint = SocketAddrV4::new(ip, message.port);
                        recently_dialed.retain(|_, when: &mut Instant| when.elapsed() < BEACON_PERIOD);
                        if requests.len() < MAX_IN_FLIGHT && recently_dialed.len() < MAX_RECENT_PEERS
                            && !recently_dialed.contains_key(&endpoint)
                        {
                            recently_dialed.insert(endpoint, Instant::now());
                            let identity = identity.clone();
                            let info = info.clone();
                            requests.spawn(async move {
                                let _ = registration::reply(&identity, endpoint, message.protocol, message.fingerprint, &info).await;
                            });
                        }
                    }
                    Some(MulticastEvent::Discovered { .. }) => {}
                    Some(MulticastEvent::SocketsFailed) | None => {
                        if let Some(sockets) = sockets.take() { sockets.close().await; }
                        self.set_warning(Some("Network discovery sockets closed. Select Refresh to try again.".to_owned()));
                    }
                }
            }
        }

        requests.shutdown().await;
        if let Some(sockets) = sockets {
            sockets.close().await;
        }
    }

    async fn announce(&self, sockets: &mut Option<Sockets>, device: &MulticastDevice, caps: Option<Value>) {
        let interfaces = match addresses() {
            Ok(interfaces) => interfaces,
            Err(error) => {
                self.set_warning(Some(format!("Could not enumerate network interfaces: {error}")));
                return;
            }
        };
        if sockets.as_ref().is_none_or(|bound| bound.interfaces != interfaces) {
            if let Some(bound) = sockets.take() {
                bound.close().await;
            }
            match Sockets::bind(self.port, device, caps, interfaces).await {
                Ok(bound) => *sockets = Some(bound),
                Err(error) => {
                    self.set_warning(Some(format!("Network discovery is unavailable: {error}")));
                    return;
                }
            }
        }
        if let Some(bound) = sockets {
            bound.handle.send_announcement(true).await;
            self.set_warning(None);
        }
    }
}

async fn receive(sockets: &mut Option<Sockets>) -> Option<MulticastEvent> {
    match sockets {
        Some(sockets) => sockets.events.recv().await,
        None => std::future::pending().await,
    }
}

fn addresses() -> std::io::Result<BTreeSet<Ipv4Addr>> {
    Ok(if_addrs::get_if_addrs()?.into_iter()
        .filter(|interface| !interface.is_loopback())
        .filter_map(|interface| match interface.ip() {
            IpAddr::V4(address) => Some(address),
            _ => None,
        })
        .collect())
}

fn peer_data(ip: Ipv4Addr, message: &MulticastMessageV2, payload: &Value) -> Option<Value> {
    if message.alias.encode_utf16().count() > 100
        || !message.version.starts_with("2.")
        || message.version.len() > 64
        || message.fingerprint.is_empty()
        || message.fingerprint.encode_utf16().count() > 128
        || message.port == 0
    {
        return None;
    }
    let mut info = json!({
        "alias": message.alias,
        "version": message.version,
        "deviceModel": message.device_model.as_ref().filter(|model| model.len() <= 1024),
        "deviceType": payload["deviceType"].as_str().filter(|kind| kind.len() <= 128),
        "fingerprint": message.fingerprint,
        "port": message.port,
        "protocol": message.protocol.as_str(),
        "download": message.download,
    });
    if let Some(caps) = capabilities(payload) {
        info["locallink"] = caps;
    }
    Some(json!({ "ip": ip, "info": info }))
}

fn capabilities(payload: &Value) -> Option<Value> {
    let caps = payload.get("locallink")?.as_object()?;
    let known: Map<String, Value> = ["clipboard", "receipts", "messages", "speedTest", "streamDigest"].into_iter()
        .filter_map(|key| {
            let flag = caps.get(key)?.as_u64()?;
            (flag <= 1).then(|| (key.to_owned(), json!(flag)))
        })
        .collect();
    Some(Value::Object(known))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport_fixture::LegacyPeer;

    #[tokio::test]
    #[ignore = "requires an active IPv4 multicast interface and the legacy test peer"]
    async fn discovers_a_legacy_peer_and_answers_with_https_registration() {
        let port = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap().local_addr().unwrap().port();
        let mut legacy = LegacyPeer::start(Some(port));
        let legacy_info = legacy.next().await;
        let identity = Identity::open(&legacy.directory).unwrap();
        let fingerprint = identity.fingerprint().unwrap();
        let info = json!({
            "alias": "Rust discovery fixture",
            "version": "2.2",
            "deviceModel": "win32",
            "deviceType": "desktop",
            "fingerprint": fingerprint,
            "port": 53317,
            "protocol": "https",
            "download": false,
            "locallink": { "messages": 1, "receipts": 1 },
        });
        let (discovery, mut service) = Discovery::new();
        service.port = port;
        let (outbound, mut records) = mpsc::channel(64);
        let task = tokio::spawn(service.run(identity, info, outbound));
        let result = time::timeout(Duration::from_secs(20), async {
            let peer = loop {
                let record = records.recv().await.expect("Rust discovery stopped");
                if record["info"]["fingerprint"] == legacy_info["fingerprint"] { break record; }
            };
            assert_eq!(peer["info"]["locallink"], legacy_info["locallink"]);
            let mut saw_rust = false;
            let mut registered = false;
            while !(saw_rust && registered) {
                let event = legacy.next().await;
                if event["peer"]["userId"] == format!("localsend:{fingerprint}") {
                    assert_eq!(event["peer"]["localLinkClient"], true);
                    saw_rust = true;
                }
                registered |= event["registered"] == true;
            }
        }).await;
        discovery.stop();
        task.await.unwrap();
        result.expect("native and legacy discovery did not see one another");
    }
}
