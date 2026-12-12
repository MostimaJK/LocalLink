use crate::identity::Identity;
use localsend::{http::client::LsHttpClientV2, model::discovery::ProtocolType};
use serde_json::{json, Value};
use std::{net::{Ipv4Addr, SocketAddrV4}, time::Duration};

pub fn parse_endpoint(address: &str) -> Result<SocketAddrV4, String> {
    let endpoint = address.parse::<Ipv4Addr>().map(|address| SocketAddrV4::new(address, 53317))
        .or_else(|_| address.parse::<SocketAddrV4>())
        .map_err(|_| "Enter an IPv4 address with an optional port".to_owned())?;
    if endpoint.port() == 0 {
        return Err("Enter an IPv4 address with an optional port".to_owned());
    }
    Ok(endpoint)
}

pub async fn discover(identity: &Identity, endpoint: SocketAddrV4, info: Value) -> Result<Value, String> {
    let own_fingerprint = identity.fingerprint()?;
    if info["fingerprint"].as_str() != Some(&own_fingerprint) {
        return Err("The transfer service is using a different device identity".to_owned());
    }
    let response = register(identity, endpoint, ProtocolType::Https, None, &info, Duration::from_secs(10)).await?;
    let peer = response.cert_fingerprint.ok_or("Device certificate was unavailable")?.to_ascii_lowercase();
    if peer == own_fingerprint {
        return Err("Not a compatible nearby device".to_owned());
    }
    let mut body = response.body;
    let info = body.as_object_mut().ok_or("Not a compatible nearby device")?;
    info.insert("fingerprint".to_owned(), json!(peer));
    info.insert("port".to_owned(), json!(endpoint.port()));
    info.insert("protocol".to_owned(), json!("https"));
    Ok(json!({ "ip": endpoint.ip(), "info": body }))
}

pub async fn reply(
    identity: &Identity,
    endpoint: SocketAddrV4,
    protocol: ProtocolType,
    advertised_fingerprint: String,
    info: &Value,
) -> Result<(), String> {
    let expected = match protocol {
        ProtocolType::Https => {
            if advertised_fingerprint.len() != 64 || !advertised_fingerprint.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err("Invalid peer certificate fingerprint".to_owned());
            }
            Some(advertised_fingerprint)
        }
        ProtocolType::Http => None,
    };
    register(identity, endpoint, protocol, expected, info, Duration::from_secs(3)).await?;
    Ok(())
}

async fn register(
    identity: &Identity,
    endpoint: SocketAddrV4,
    protocol: ProtocolType,
    expected: Option<String>,
    info: &Value,
    timeout: Duration,
) -> Result<localsend::http::client::ResultWithPublicKey<Value>, String> {
    let client = LsHttpClientV2::try_new(&identity.private, &identity.cert, expected, Some(timeout))
        .map_err(|error| error.to_string())?;
    client.register_payload::<_, Value>(protocol, &endpoint.ip().to_string(), endpoint.port(), info)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport_fixture::LegacyPeer;
    use std::fs;

    #[tokio::test]
    #[ignore = "requires the legacy test peer and its npm dependencies"]
    async fn registers_with_legacy_locallink_and_keeps_extension_fields() {
        let mut fixture = LegacyPeer::start(None);
        let legacy = fixture.next().await;
        let target = SocketAddrV4::new(Ipv4Addr::LOCALHOST, legacy["port"].as_u64().unwrap() as u16);
        let identity = Identity::open(&fixture.directory).unwrap();
        let registration = json!({
            "alias": "LocalLink Rust fixture",
            "version": "2.2",
            "deviceModel": "win32",
            "deviceType": "desktop",
            "fingerprint": identity.fingerprint().unwrap(),
            "port": 53317,
            "protocol": "https",
            "download": false,
            "locallink": { "messages": 1, "receipts": 1 }
        });
        let discovered = discover(&identity, target, registration).await.unwrap();
        assert_eq!(discovered["info"]["fingerprint"], legacy["fingerprint"]);
        assert_eq!(discovered["info"]["locallink"], legacy["locallink"]);

        let node_identity: Identity = serde_json::from_slice(&fs::read(fixture.directory.join("node-peer").join(crate::identity::FILE_NAME)).unwrap()).unwrap();
        assert_eq!(json!(node_identity.fingerprint().unwrap()), legacy["fingerprint"]);
    }
}
