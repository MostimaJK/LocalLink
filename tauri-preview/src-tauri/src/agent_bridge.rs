use crate::{
    file_send, incoming::Receiver, peers::Peers, search, selection, start_job, with_search,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    io,
    os::windows::{ffi::OsStringExt, io::AsRawHandle},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions},
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use windows_sys::Win32::Storage::FileSystem::{GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED};

const PREFIX: &str = r"\\.\pipe\LocalLink-Inbox-";
const MAX_REQUEST: usize = 16 * 1024;
const MAX_REPLY: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ScopeMode {
    Off,
    Folder,
    All,
}

#[derive(Serialize)]
pub struct Scope {
    pub mode: ScopeMode,
    pub folder: Option<PathBuf>,
}

impl Scope {
    fn roots(&self) -> Result<Vec<PathBuf>, String> {
        match self.mode {
            ScopeMode::Off => Err("MCP file search disabled".to_owned()),
            ScopeMode::All => Ok(search::drive_roots()),
            ScopeMode::Folder => {
                let folder = self
                    .folder
                    .as_deref()
                    .ok_or("Choose a search folder first")?;
                Ok(vec![checked_folder(folder)?])
            }
        }
    }

    fn authorize(&self, path: &Path) -> Result<AuthorizedFile, String> {
        if !path.is_absolute() {
            return Err("Choose an absolute file path".to_owned());
        }
        let root = match self.mode {
            ScopeMode::All => path
                .ancestors()
                .last()
                .ok_or("File unavailable")?
                .to_owned(),
            ScopeMode::Folder => checked_folder(
                self.folder
                    .as_deref()
                    .ok_or("Choose a search folder first")?,
            )?,
            ScopeMode::Off => return Err("MCP file search disabled".to_owned()),
        };
        let path = search::validate(&root, path)
            .ok_or("File outside the authorized scope or unavailable")?;
        let file = file_send::open(&path).map_err(|_| "File unavailable")?;
        let mut handle_path = vec![0; 32_768];
        let length = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                handle_path.as_mut_ptr(),
                handle_path.len() as u32,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        if length == 0
            || length >= handle_path.len()
            || PathBuf::from(OsString::from_wide(&handle_path[..length])) != path
        {
            return Err("Authorized file changed before it could be opened".to_owned());
        }
        let bytes = file.metadata().map_err(|_| "File unavailable")?.len();
        let stamp = file_send::disk_identity(&file, bytes).ok_or("File identity unavailable")?;
        Ok(AuthorizedFile { path, stamp })
    }
}

fn checked_folder(folder: &Path) -> Result<PathBuf, String> {
    let actual = folder
        .canonicalize()
        .map_err(|_| "Choose a search folder first")?;
    let normalize = |path: &Path| {
        search::windows_display_path(path)
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    if !actual.is_dir() || normalize(&actual) != normalize(folder) {
        return Err("Search folder changed; choose it again".to_owned());
    }
    Ok(actual)
}

#[derive(PartialEq)]
struct AuthorizedFile {
    path: PathBuf,
    stamp: String,
}

#[derive(Serialize, Deserialize)]
pub struct Descriptor {
    socket: String,
    token: String,
}

pub struct Bridge(CancellationToken);

impl Drop for Bridge {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

impl Bridge {
    pub fn stop(&self) {
        self.0.cancel();
    }

    pub async fn start(app: AppHandle, receiver: &Receiver) -> Result<Self, String> {
        let socket = format!("{PREFIX}{}", Uuid::new_v4());
        let mut random = [0; 32];
        SystemRandom::new()
            .fill(&mut random)
            .map_err(|_| "Could not initialize the MCP bridge")?;
        let descriptor = Descriptor {
            socket,
            token: URL_SAFE_NO_PAD.encode(random),
        };
        let server = server_options(true)
            .create(&descriptor.socket)
            .map_err(|error| error.to_string())?;
        receiver.save_inbox_bridge(&descriptor)?;
        let stop = CancellationToken::new();
        tokio::spawn(listen(app, descriptor, server, stop.clone()));
        Ok(Self(stop))
    }
}

fn server_options(first: bool) -> ServerOptions {
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        .reject_remote_clients(true);
    options
}

async fn listen(
    app: AppHandle,
    descriptor: Descriptor,
    mut server: NamedPipeServer,
    stop: CancellationToken,
) {
    let slots = Arc::new(tokio::sync::Semaphore::new(6));
    loop {
        let permit = tokio::select! {
            _ = stop.cancelled() => break,
            permit = slots.clone().acquire_owned() => match permit { Ok(value) => value, Err(_) => break },
        };
        let connection = tokio::select! {
            _ = stop.cancelled() => break,
            connection = server.connect() => connection,
        };
        if connection.is_err() {
            break;
        }
        let Ok(next) = server_options(false).create(&descriptor.socket) else {
            break;
        };
        let channel = std::mem::replace(&mut server, next);
        let app = app.clone();
        let token = descriptor.token.clone();
        let stop = stop.clone();
        tokio::spawn(async move {
            let _permit = permit;
            tokio::select! {
                _ = stop.cancelled() => {}
                _ = serve_connection(app, channel, &token) => {}
            }
        });
    }
}

async fn serve_connection(
    app: AppHandle,
    mut channel: NamedPipeServer,
    token: &str,
) -> io::Result<()> {
    let request = timeout(
        Duration::from_secs(3),
        read_frame(&mut channel, MAX_REQUEST),
    )
    .await??;
    let request: Value = serde_json::from_slice(&request)?;
    let result = if request["token"].as_str() != Some(token) {
        Err("Unauthorized".to_owned())
    } else if request["name"] == "send_local_file" {
        dispatch(app, &request).await
    } else {
        timeout(Duration::from_secs(32), dispatch(app, &request))
            .await
            .unwrap_or_else(|_| Err("LocalLink did not respond in time".to_owned()))
    };
    let reply = match result {
        Ok(value) => json!({ "result": value }),
        Err(error) => json!({ "error": error }),
    };
    timeout(
        Duration::from_secs(3),
        write_frame(&mut channel, &serde_json::to_vec(&reply)?),
    )
    .await??;
    // Let the client consume the reply before Windows closes this pipe instance.
    let _ = timeout(Duration::from_secs(2), channel.read_u8()).await;
    Ok(())
}

fn permitted_scope(app: &AppHandle) -> Result<Scope, String> {
    let receiver = app.state::<Arc<Receiver>>();
    if receiver.setting("agent.enabled")? != Some(Value::Bool(true)) {
        return Err("Enable MCP access in LocalLink settings".to_owned());
    }
    let scope = receiver.inbox_scope()?;
    if scope.mode == ScopeMode::Off {
        return Err("MCP file search disabled".to_owned());
    }
    Ok(scope)
}

fn online_peers(app: &AppHandle) -> Result<Vec<Value>, String> {
    app.state::<Peers>()
        .paired_online(&app.state::<Arc<Receiver>>())
}

async fn dispatch(app: AppHandle, packet: &Value) -> Result<Value, String> {
    let scope = permitted_scope(&app)?;
    let args = &packet["args"];
    match packet["name"].as_str() {
        Some("list_send_devices") => Ok(json!(online_peers(&app)?)),
        Some("search_local_files") => {
            let query = args["query"].as_str().ok_or("Enter a filename")?.to_owned();
            tokio::task::spawn_blocking(move || {
                let roots = scope.roots()?;
                let mut result = with_search(&app, |search| {
                    search.find_inbox(&roots, scope.mode == ScopeMode::All, &query)
                })?;
                let current = permitted_scope(&app)?;
                if current.mode == ScopeMode::Folder {
                    result.retain_in(&current.roots()?);
                }
                if scope.mode == ScopeMode::Folder {
                    result.retain_in(&roots);
                }
                Ok(json!(result))
            })
            .await
            .map_err(|error| error.to_string())?
        }
        Some("send_local_file") => {
            let peer = args["peerId"]
                .as_str()
                .ok_or("Choose an online paired device")?;
            let path = PathBuf::from(args["path"].as_str().ok_or("Choose an authorized file")?);
            if !online_peers(&app)?
                .iter()
                .any(|candidate| candidate["id"] == peer)
            {
                return Err("Choose an online paired device".to_owned());
            }
            let requested = path.clone();
            let initial = tokio::task::spawn_blocking(move || scope.authorize(&requested))
                .await
                .map_err(|error| error.to_string())??;
            let plan = crate::route_to(&app, peer).await?;
            let current_app = app.clone();
            let checked = tokio::task::spawn_blocking(move || {
                permitted_scope(&current_app)?.authorize(&path)
            })
            .await
            .map_err(|error| error.to_string())??;
            if checked != initial
                || !online_peers(&app)?
                    .iter()
                    .any(|candidate| candidate["id"] == peer)
            {
                return Err("File or permission changed".to_owned());
            }
            let name = checked
                .path
                .file_name()
                .and_then(|part| part.to_str())
                .ok_or("Invalid file name")?
                .to_owned();
            let file = selection::TransferFile {
                path: checked.path,
                name,
            };
            let batch = Arc::new(file_send::Batch::authorized_file(
                peer,
                file,
                &plan.target,
                checked.stamp,
            ));
            let (send, receive) = tokio::sync::oneshot::channel();
            start_job(
                app,
                peer,
                batch,
                |batch| async move {
                    file_send::send(batch, plan.identity, plan.target, plan.info, None).await
                },
                Some(send),
            )?;
            let (records, error) = receive
                .await
                .map_err(|_| "Could not save the transfer result")?;
            let records = serde_json::to_value(records).map_err(|error| error.to_string())?;
            let rows = records.as_array().ok_or("Transfer result unavailable")?;
            let remaining: Vec<_> = rows
                .iter()
                .filter(|row| row["status"] != "delivered")
                .map(
                    |row| json!({ "name": row["name"], "path": row["path"], "retryId": row["id"] }),
                )
                .collect();
            if let Some(error) = error {
                if rows.iter().all(|row| row["status"] == "cancelled") {
                    return Ok(json!({ "ok": false, "cancelled": true, "remaining": remaining }));
                }
                return Ok(json!({ "ok": false, "error": error, "remaining": remaining }));
            }
            Ok(
                json!({ "ok": true, "records": records, "emptyFolders": [], "remaining": remaining }),
            )
        }
        _ => Err("Unknown tool".to_owned()),
    }
}

pub fn call(descriptor: Descriptor, name: &str, args: Value) -> Result<Value, String> {
    if !descriptor
        .socket
        .strip_prefix(PREFIX)
        .is_some_and(|id| Uuid::parse_str(id).is_ok())
    {
        return Err("Open LocalLink first".to_owned());
    }
    let payload =
        serde_json::to_vec(&json!({ "token": descriptor.token, "name": name, "args": args }))
            .map_err(|error| error.to_string())?;
    if payload.len() > MAX_REQUEST {
        return Err("MCP request too large".to_owned());
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    let reply = runtime.block_on(async {
        let mut channel = timeout(Duration::from_secs(4), async {
            loop {
                match ClientOptions::new().open(&descriptor.socket) {
                    Ok(channel) => return Ok(channel),
                    Err(error) if error.raw_os_error() == Some(231) => {
                        sleep(Duration::from_millis(50)).await
                    }
                    Err(error) => return Err(error),
                }
            }
        })
        .await
        .map_err(|_| "LocalLink did not respond in time")?
        .map_err(|_| "Open LocalLink first")?;
        timeout(Duration::from_secs(3), write_frame(&mut channel, &payload))
            .await
            .map_err(|_| "LocalLink did not respond in time")?
            .map_err(|_| "Open LocalLink first")?;
        let response = if name == "send_local_file" {
            read_frame(&mut channel, MAX_REPLY).await
        } else {
            timeout(Duration::from_secs(38), read_frame(&mut channel, MAX_REPLY))
                .await
                .map_err(|_| "LocalLink did not respond in time")?
        }
        .map_err(|_| "LocalLink stopped before sending a result")?;
        let _ = channel.write_u8(0).await;
        serde_json::from_slice::<Value>(&response).map_err(|_| "Invalid response from LocalLink")
    })?;
    if let Some(error) = reply["error"].as_str() {
        return Err(error.to_owned());
    }
    Ok(reply["result"].clone())
}

async fn read_frame(channel: &mut (impl AsyncRead + Unpin), limit: usize) -> io::Result<Vec<u8>> {
    let length = channel.read_u32().await? as usize;
    if length > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "MCP frame exceeds limit",
        ));
    }
    let mut data = vec![0; length];
    channel.read_exact(&mut data).await?;
    Ok(data)
}

async fn write_frame(channel: &mut (impl AsyncWrite + Unpin), data: &[u8]) -> io::Result<()> {
    channel.write_u32(data.len() as u32).await?;
    channel.write_all(data).await?;
    channel.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn authorizes_exact_file_identity_inside_scope_only() {
        let fixture = std::env::temp_dir().join(format!("ll-agent-scope-{}", Uuid::new_v4()));
        let folder = fixture.join("scope");
        let outside = fixture.join("not-shared.txt");
        let inside = folder.join("shared.txt");
        fs::create_dir_all(&folder).unwrap();
        fs::write(&inside, "original").unwrap();
        fs::write(&outside, "private").unwrap();

        let scope = Scope {
            mode: ScopeMode::Folder,
            folder: Some(folder.clone()),
        };
        let original = scope.authorize(&inside).unwrap();
        assert!(scope.authorize(&outside).is_err());
        fs::write(&inside, "new contents").unwrap();
        assert!(scope.authorize(&inside).unwrap() != original);
        assert!(Scope {
            mode: ScopeMode::Off,
            folder: Some(folder.clone())
        }
        .authorize(&inside)
        .is_err());
        assert!(Scope {
            mode: ScopeMode::All,
            folder: None
        }
        .authorize(&outside)
        .is_ok());

        fs::remove_file(inside).unwrap();
        fs::remove_file(outside).unwrap();
        fs::remove_dir(folder).unwrap();
        fs::remove_dir(fixture).unwrap();
    }
}
