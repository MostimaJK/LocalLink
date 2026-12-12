use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::Duration,
};
use tokio::sync::mpsc;
use uuid::Uuid;

pub struct LegacyPeer {
    pub directory: PathBuf,
    child: Child,
    messages: mpsc::Receiver<Value>,
}

impl LegacyPeer {
    pub fn start(discovery_port: Option<u16>) -> Self {
        Self::launch(discovery_port, "", None)
    }

    pub fn receive(mode: &str) -> Self {
        Self::launch(None, mode, None)
    }

    pub fn send(port: u16, source: &Path) -> Self {
        Self::launch(None, "send", Some((port, Some(source))))
    }

    pub fn control(port: u16) -> Self {
        Self::launch(None, "control", Some((port, None)))
    }

    pub fn text(&mut self, text: &str) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{text}").unwrap();
    }

    fn launch(discovery_port: Option<u16>, mode: &str, outgoing: Option<(u16, Option<&Path>)>) -> Self {
        let directory = std::env::temp_dir().join(format!("locallink-network-test-{}", Uuid::new_v4()));
        let peer_data = directory.join("node-peer");
        fs::create_dir_all(&peer_data).unwrap();
        let preview = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut command = Command::new("node");
        command.arg(preview.join("tests/fixtures/legacy-registration.cjs"))
            .arg(&peer_data)
            .arg(discovery_port.unwrap_or_default().to_string())
            .arg(mode);
        if let Some((port, source)) = outgoing {
            command.arg(port.to_string());
            if let Some(source) = source { command.arg(source); }
        }
        let mut child = command
            .env("NODE_PATH", preview.join("sidecar/node_modules"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, messages) = mpsc::channel(64);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(message) = serde_json::from_str(&line) else { break };
                if tx.blocking_send(message).is_err() { break; }
            }
        });
        Self { directory, child, messages }
    }

    pub async fn next(&mut self) -> Value {
        tokio::time::timeout(Duration::from_secs(15), self.messages.recv())
            .await.expect("legacy peer did not report a result").expect("legacy peer stopped")
    }
}

impl Drop for LegacyPeer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if self.directory.parent() == Some(std::env::temp_dir().as_path()) {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}
