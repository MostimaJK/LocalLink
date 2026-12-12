use crate::{identity::Identity, incoming::{Listener, Receiver}};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::Arc};
use tokio::sync::mpsc;

pub async fn start(data: &Path, peers: mpsc::Sender<Value>) -> Result<(Arc<Receiver>, Listener), String> {
    let data = data.to_path_buf();
    let (receive, identity) = tokio::task::spawn_blocking(move || initialize(&data, peers))
        .await.map_err(display)??;
    let listener = match receive.listen(53317, &identity).await {
        Ok(listener) => listener,
        Err(_) => receive.listen(0, &identity).await?,
    };
    Ok((receive, listener))
}

fn initialize(data: &Path, peers: mpsc::Sender<Value>) -> Result<(Arc<Receiver>, Identity), String> {
    fs::create_dir_all(data).map_err(display)?;
    let identity = Identity::open(data)?;
    let info = json!({
        "version": "2.2", "deviceModel": "win32", "deviceType": "desktop",
        "fingerprint": identity.fingerprint()?, "protocol": "https", "download": false,
        "locallink": { "clipboard": 0, "receipts": 1, "messages": 1, "speedTest": 0, "streamDigest": 1 }
    });
    let receive = Receiver::new(data.to_path_buf(), info.clone(), &data.join("preview.sqlite"))?;
    let alias = receive.profile_alias()?.filter(|name| !name.is_empty())
        .or_else(|| std::env::var("COMPUTERNAME").ok().filter(|name| !name.is_empty()))
        .unwrap_or_else(|| "LocalLink".to_owned());
    let preferred = receive.setting("locallink.receiveDir")?
        .and_then(|value| value.as_str().map(PathBuf::from))
        .filter(|path| path.is_absolute() && fs::create_dir_all(path).is_ok());
    let directory = preferred.unwrap_or_else(|| data.join("Received"));
    fs::create_dir_all(&directory).map_err(display)?;
    let mut info = info;
    info["alias"] = json!(alias);
    receive.configure(directory, info, peers)?;
    Ok((receive, identity))
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}
