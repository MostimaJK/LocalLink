use crate::{identity::Identity, incoming::{Listener, Receiver}, worker::Worker};
use serde_json::Value;
use std::{fs, path::{Path, PathBuf}, sync::Arc};
use tokio::sync::mpsc;

pub async fn start(
    data: &Path,
    cache: &Path,
    peers: mpsc::Sender<Value>,
) -> Result<(Arc<Receiver>, Listener, Worker), String> {
    fs::create_dir_all(data).map_err(display)?;
    let identity = Identity::open(data)?;
    let fingerprint = identity.fingerprint()?;
    let receive = Receiver::new(data.to_path_buf(), Value::Null, &data.join("preview.sqlite"))?;
    let listener = match receive.listen(53317, &identity).await {
        Ok(listener) => listener,
        Err(_) => receive.listen(0, &identity).await?,
    };

    let data = data.to_path_buf();
    let cache = cache.to_path_buf();
    let port = listener.port();
    let receive_config = receive.clone();
    let worker = tokio::task::spawn_blocking(move || -> Result<Worker, String> {
        let worker = Worker::start(&data, &cache, port);
        let info = worker.request("registration_info", Value::Null)?;
        let snapshot = worker.request("snapshot", Value::Null)?;
        let directory = snapshot["receiveDir"].as_str().map(PathBuf::from).ok_or("Receive folder unavailable")?;
        if info["fingerprint"].as_str() != Some(fingerprint.as_str()) || info["port"].as_u64() != Some(u64::from(port)) {
            return Err("The transfer service and receiver do not share the same identity and port".to_owned());
        }
        receive_config.configure(directory, info, peers)?;
        Ok(worker)
    }).await.map_err(display)??;
    Ok((receive, listener, worker))
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}
