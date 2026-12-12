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
    let client = LsHttpClientV2::try_new(&identity.private, &identity.cert, None, Some(Duration::from_secs(10)))
        .map_err(|error| error.to_string())?;
    let response = client.register_payload::<_, Value>(ProtocolType::Https, &endpoint.ip().to_string(), endpoint.port(), &info)
        .await.map_err(|error| error.to_string())?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::{Child, Command, Stdio}};
    use uuid::Uuid;

    struct Fixture {
        directory: PathBuf,
        child: Child,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            if self.directory.parent() == Some(std::env::temp_dir().as_path()) {
                let _ = fs::remove_dir_all(&self.directory);
            }
        }
    }

    #[test]
    #[ignore = "requires the legacy test peer and its npm dependencies"]
    fn registers_with_legacy_locallink_and_keeps_extension_fields() {
        let directory = std::env::temp_dir().join(format!("locallink-register-test-{}", Uuid::new_v4()));
        let peer_data = directory.join("node-peer");
        fs::create_dir_all(&peer_data).unwrap();
        let preview = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut child = Command::new("node")
            .arg(preview.join("tests/fixtures/legacy-registration.cjs"))
            .arg(&peer_data)
            .env("NODE_PATH", preview.join("sidecar/node_modules"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let fixture = Fixture { directory, child };
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        let legacy: Value = serde_json::from_str(&line).unwrap();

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
        let discovered = tauri::async_runtime::block_on(discover(&identity, target, registration)).unwrap();
        assert_eq!(discovered["info"]["fingerprint"], legacy["fingerprint"]);
        assert_eq!(discovered["info"]["locallink"], legacy["locallink"]);

        let node_identity: Identity = serde_json::from_slice(&fs::read(peer_data.join(crate::identity::FILE_NAME)).unwrap()).unwrap();
        assert_eq!(json!(node_identity.fingerprint().unwrap()), legacy["fingerprint"]);
    }
}
