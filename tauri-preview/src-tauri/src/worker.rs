use serde_json::{json, Value};
use crate::{assets, identity::Identity};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Mutex},
    time::Duration,
};

const RUNTIME: &[u8] = include_bytes!("../../.build/runtime.zip");

pub struct Worker(Mutex<Result<Process, String>>);

struct Process {
    child: Child,
    input: Option<BufWriter<ChildStdin>>,
    responses: mpsc::Receiver<Result<Value, String>>,
    sequence: u64,
}

impl Worker {
    pub fn start(data: &Path, cache: &Path, listener_port: u16) -> Self {
        Self(Mutex::new(Process::start(data, cache, listener_port)))
    }

    pub fn request(&self, method: &str, args: Value) -> Result<Value, String> {
        let mut state = self.0.lock().map_err(|error| error.to_string())?;
        let process = state.as_mut().map_err(|error| error.clone())?;
        if let Some(status) = process.child.try_wait().map_err(|error| error.to_string())? {
            let message = format!("The transfer service exited ({status})");
            *state = Err(message.clone());
            return Err(message);
        }
        process.sequence += 1;
        let id = process.sequence;
        let input = process.input.as_mut().ok_or("The transfer worker has no input")?;
        writeln!(input, "{}", json!({ "id": id, "method": method, "args": args }))
            .and_then(|_| input.flush())
            .map_err(|error| error.to_string())?;
        let timeout = match method {
            "import_profile" => 300,
            _ => 15,
        };
        let result = match process.responses.recv_timeout(Duration::from_secs(timeout)) {
            Ok(Ok(response)) if response["id"].as_u64() == Some(id) => response,
            _ => {
                let message = "The transfer service stopped responding".to_owned();
                *state = Err(message.clone());
                return Err(message);
            }
        };
        if let Some(error) = result["error"].as_str() {
            return Err(error.to_owned());
        }
        Ok(result["value"].clone())
    }

    pub fn stop(&self) {
        if let Ok(mut worker) = self.0.lock() {
            *worker = Err("The transfer service has stopped".to_owned());
        }
    }
}

impl Process {
    fn start(data: &Path, cache: &Path, listener_port: u16) -> Result<Self, String> {
        fs::create_dir_all(data).map_err(|error| error.to_string())?;
        Identity::open(data)?;
        let runtime = assets::extract(cache, "runtime", RUNTIME)?;
        let log = File::options()
            .create(true)
            .append(true)
            .open(data.join("transfer-worker.log"))
            .map_err(|error| error.to_string())?;
        let mut child = Command::new(runtime.join("node.exe"))
            .arg(runtime.join("worker.cjs"))
            .arg(data)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("LOCALLINK_PREVIEW_LOOPBACK")
            .env("LOCALLINK_NATIVE_DISCOVERY", "1")
            .env("LOCALLINK_NATIVE_LISTENER_PORT", listener_port.to_string())
            .current_dir(&runtime)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(log))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|error| error.to_string())?;
        let input = BufWriter::new(child.stdin.take().expect("piped stdin"));
        let output = BufReader::new(child.stdout.take().expect("piped stdout"));
        let (sender, responses) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for line in output.lines() {
                let response = line
                    .map_err(|error| error.to_string())
                    .and_then(|value| serde_json::from_str(&value).map_err(|error| error.to_string()));
                if sender.send(response).is_err() {
                    return;
                }
            }
        });
        Ok(Self { child, input: Some(input), responses, sequence: 0 })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        drop(self.input.take());
        for _ in 0..40 {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
