#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_bridge;
mod assets;
mod browser_share;
mod discovery;
mod desktop_lifecycle;
mod desktop_clipboard;
mod login_start;
mod everything;
mod file_send;
mod identity;
mod inbox_mcp;
mod jobs;
mod incoming;
mod incoming_disk;
mod peers;
mod profile;
mod receive_boot;
mod registration;
mod search;
mod search_state;
mod shell_files;
mod transfer_files;
mod selection;
mod update;


#[cfg(test)]
mod transport_fixture;

use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, path::PathBuf, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc, Mutex}};
use uuid::Uuid;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};


#[derive(Default)]
struct SelectedFiles(Mutex<HashSet<PathBuf>>);

#[derive(Default)]
struct ReceivedCleanup(Mutex<()>);

#[derive(Default)]
struct ClipboardRequest {
    sequence: AtomicU64,
    write: Mutex<()>,
}

struct NativeSearch(Mutex<Result<search_state::LocalSearch, String>>);

#[derive(Default)]
struct NativeUpdate(Mutex<update::Status>);

struct NativeSendPlan {
    target: file_send::Target,
    identity: identity::Identity,
    info: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetrySource {
    peer_id: String,
    path: Option<PathBuf>,
    name: String,
    text: Option<String>,
    previous: Option<file_send::PreviousReceipt>,
}

#[tauri::command]
async fn snapshot(app: AppHandle) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>();
    let mut offers = receiver.offers();
    let share = app.state::<browser_share::Shares>().current().await;
    if let Some(room) = &share {
        offers.extend(room.offers());
    }
    let (jobs, pending_sends) = app.state::<jobs::Jobs>().snapshot();
    let pending_receives = receiver.active_records();
    let handle = app.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let receiver = handle.state::<Arc<incoming::Receiver>>();
        let mut records = receiver.history()?;
        let mut known: HashSet<String> = records.iter().filter_map(|record| record["id"].as_str().map(str::to_owned)).collect();
        for record in pending_sends.into_iter().map(serde_json::to_value)
            .chain(pending_receives.into_iter().map(serde_json::to_value))
        {
            let record = record.map_err(|error| error.to_string())?;
            if record["id"].as_str().is_some_and(|id| known.insert(id.to_owned())) {
                records.push(record);
            }
        }
        records.sort_by_key(|record| std::cmp::Reverse(record["startedAt"].as_u64().unwrap_or_default()));
        let data = handle.path().app_local_data_dir().map_err(|error| error.to_string())?;
        let receiver_info = receiver.announcement();
        let imported = receiver.profile_loaded();
        let receive_dir = receiver.directory();
        let peers = handle.state::<peers::Peers>().snapshot(&receiver)?;
        let devices = receiver.device_directory(&peers)?;
        let mut snapshot = json!({
            "alias": receiver_info["alias"], "port": receiver_info["port"], "receiveDir": dunce::simplified(&receive_dir),
            "warning": handle.state::<discovery::Discovery>().warning().unwrap_or_default(),
            "profileImported": imported, "restartRequired": !imported && data.join(profile::PROFILE).is_dir(),
            "share": share.map(|room| room.snapshot()), "shareTls": browser_share::tls_configured(),
            "shareAddresses": browser_share::addresses(), "offers": offers, "transfers": records, "jobs": jobs,
            "peers": peers, "devices": devices,
        });
        with_search(&handle, |search| {
            search.add_to_snapshot(&mut snapshot);
            snapshot["update"] = with_update(&handle, |status| Ok(status.snapshot()))?;
            Ok(snapshot)
        })
    })
    .await
    .map_err(|error| error.to_string())??;
    static ACKNOWLEDGED: AtomicBool = AtomicBool::new(false);
    if !ACKNOWLEDGED.load(Ordering::Acquire) {
        let update_id = std::env::args().find_map(|argument| argument.strip_prefix("--locallink-update-id=").map(str::to_owned));
        if let Some(id) = update_id {
            let target = std::env::current_exe().map_err(|error| error.to_string())?;
            let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
            let current = app.package_info().version.to_string();
            tauri::async_runtime::spawn_blocking(move || update::acknowledge(&id, &current, &target, &data))
                .await
                .map_err(|error| error.to_string())??;
        }
        ACKNOWLEDGED.store(true, Ordering::Release);
    }
    Ok(snapshot)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum WindowAction {
    Minimize,
    ToggleMaximize,
    Close,
    StartDragging,
}

#[tauri::command]
fn shell_window_control(window: tauri::WebviewWindow, action: WindowAction) -> Result<(), String> {
    let result = match action {
        WindowAction::Minimize => window.minimize(),
        WindowAction::ToggleMaximize => {
            if window.is_maximized().map_err(|error| error.to_string())? {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        WindowAction::Close => window.close(),
        WindowAction::StartDragging => window.start_dragging(),
    };
    result.map_err(|error| error.to_string())
}

#[tauri::command]
fn shell_window_state(window: tauri::WebviewWindow) -> Result<Value, String> {
    Ok(json!({ "maximized": desktop_lifecycle::maximized(&window)? }))
}

#[tauri::command]
async fn login_start_preference(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || login_start::configure(&identifier, enabled))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn shell_bootstrap(app: AppHandle) -> Result<Value, String> {
    let version = app.package_info().version.to_string();
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    let preferences = tauri::async_runtime::spawn_blocking(move || receiver.shell_preferences())
        .await.map_err(|error| error.to_string())??;
    Ok(json!({ "version": version, "platform": "win32", "preferences": preferences }))
}

#[tauri::command]
async fn save_shell_preference(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        receiver.save_shell_preference(&key, value.clone())?;
        app.state::<desktop_lifecycle::DesktopLifecycle>().set_preference(&key, &value);
        if key == "locallink.language" {
            desktop_lifecycle::DesktopLifecycle::localize(&app, value.as_str().unwrap_or("en"))?;
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn inbox_mcp_config(app: AppHandle) -> Result<Value, String> {
    let database = app.path().app_local_data_dir().map_err(|error| error.to_string())?.join("preview.sqlite");
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok(json!({ "mcpServers": { "locallink-inbox": {
        "command": dunce::simplified(&exe),
        "args": ["--mcp-inbox", database.to_str().ok_or("Could not resolve the inbox data path")?]
    } } }))
}

#[tauri::command]
async fn inbox_scope(app: AppHandle, mode: Option<agent_bridge::ScopeMode>) -> Result<agent_bridge::Scope, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let receiver = app.state::<Arc<incoming::Receiver>>();
        if let Some(mode) = mode {
            let folder = if mode == agent_bridge::ScopeMode::Folder {
                let Some(folder) = app.dialog().file().blocking_pick_folder().and_then(|folder| folder.into_path().ok()) else {
                    return receiver.inbox_scope();
                };
                let folder = folder.canonicalize().map_err(|_| "Choose a search folder")?;
                if !folder.is_dir() {
                    return Err("Choose a search folder".to_owned());
                }
                Some(search::windows_display_path(&folder))
            } else {
                None
            };
            receiver.set_inbox_scope(mode, folder.as_deref())?;
        }
        receiver.inbox_scope()
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn inbox_grant(
    app: AppHandle, scope: incoming::InboxGrant, id: String, grant: Option<bool>,
) -> Result<bool, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.inbox_grant(scope, &id, grant))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn rediscover(app: AppHandle) -> Result<Value, String> {
    app.state::<discovery::Discovery>().refresh()?;
    snapshot(app).await
}

#[tauri::command]
async fn discover(app: AppHandle, address: String) -> Result<Value, String> {
    let endpoint = registration::parse_endpoint(&address)?;
    let info = app.state::<Arc<incoming::Receiver>>().announcement();
    let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let identity = tauri::async_runtime::spawn_blocking(move || identity::Identity::load(&data))
        .await
        .map_err(|error| error.to_string())??;
    let peer = registration::discover(&identity, endpoint, info).await?;
    let id = app.state::<peers::Peers>().observe(peer, true).ok_or("Not a compatible nearby device")?;
    let mut view = snapshot(app).await?;
    view["discoveredPeerId"] = json!(id);
    Ok(view)
}

#[tauri::command]
async fn edit_device(app: AppHandle, peer_id: String, patch: Value) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.edit_device(&peer_id, patch))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn search_device_files(app: AppHandle, query: String) -> Result<Vec<String>, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.search_device_files(&query))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn decide(app: AppHandle, id: String, accept: bool, remember: Option<bool>) -> Result<Value, String> {
    if let Ok(key) = Uuid::parse_str(&id) {
        let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
        let acted = tauri::async_runtime::spawn_blocking(move || receiver.decide_receipt(key, accept, remember.unwrap_or(false)))
            .await.map_err(|error| error.to_string())??;
        if acted {
            return Ok(Value::Null);
        }
        if let Some(room) = app.state::<browser_share::Shares>().current().await {
            if room.decide(key, accept) {
                return Ok(Value::Null);
            }
        }
    }
    Ok(Value::Null)
}

#[tauri::command]
async fn cancel(app: AppHandle, id: String) -> Result<Value, String> {
    if let Ok(native_id) = Uuid::parse_str(&id) {
        if app.state::<Arc<incoming::Receiver>>().cancel_record(native_id) {
            return Ok(json!(true));
        }
        if app.state::<jobs::Jobs>().cancel(native_id) {
            return Ok(json!(true));
        }
    }
    Ok(json!(false))
}

#[tauri::command]
async fn retry(app: AppHandle, id: String) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    let record = tauri::async_runtime::spawn_blocking(move || receiver.retry_source(&id))
        .await.map_err(|error| error.to_string())??;
    let source: RetrySource = serde_json::from_value(record).map_err(|error| error.to_string())?;
    if let Some(text) = source.text {
        return send_text(app, source.peer_id, text).await;
    }
    let file = selection::TransferFile { path: source.path.ok_or("Select the original file to send it again")?, name: source.name };
    start_file_send(app, source.peer_id, vec![file], source.previous).await
}

#[tauri::command]
async fn send_text(app: AppHandle, peer_id: String, text: String) -> Result<Value, String> {
    if text.trim().is_empty() || text.len() > 65536 {
        return Err("Enter text up to 64 KiB".to_owned());
    }
    let plan = route_to(&app, &peer_id).await?;
    if !plan.target.messages {
        return Err("This device does not support LocalLink messages".to_owned());
    }
    let batch = Arc::new(file_send::Batch::text(&peer_id, text, &plan.target));
    spawn_job(app, &peer_id, batch, |batch| async move {
        file_send::send_message(&batch, plan.identity, plan.target, plan.info).await
    }).await
}

#[tauri::command]
async fn pair(app: AppHandle, peer_id: String) -> Result<Value, String> {
    let plan = route_to(&app, &peer_id).await?;
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    let paired_peer = peer_id.clone();
    spawn_job(app, &peer_id, Arc::new(file_send::Batch::control()), |batch| async move {
        file_send::request_pair(&batch, plan.identity, &plan.target, plan.info).await?;
        tauri::async_runtime::spawn_blocking(move || receiver.commit_pair(&paired_peer, &plan.target.alias))
            .await.map_err(|error| error.to_string())?
    }).await
}

#[tauri::command]
async fn set_trust(
    app: AppHandle,
    peer_id: String,
    auto_receive: Option<bool>,
    revoke: Option<bool>,
) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.change_trust(&peer_id, auto_receive, revoke.unwrap_or(false)))
        .await.map_err(|error| error.to_string())??;
    Ok(Value::Null)
}

#[tauri::command]
async fn start_share(app: AppHandle, address: String, allow_http: bool, multiple: bool) -> Result<Value, String> {
    let address = address.parse::<std::net::Ipv4Addr>().map_err(|_| "Select an available network address")?;
    let available = tauri::async_runtime::spawn_blocking(browser_share::addresses)
        .await.map_err(|error| error.to_string())?;
    if !available.contains(&address) {
        return Err("Select an available network address".to_owned());
    }
    let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?;
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    app.state::<browser_share::Shares>().start(address, allow_http, multiple, receiver, &cache).await?;
    snapshot(app).await
}

#[tauri::command]
async fn stop_share(app: AppHandle) -> Result<Value, String> {
    app.state::<browser_share::Shares>().stop().await;
    snapshot(app).await
}

#[tauri::command]
async fn share_add(app: AppHandle, room_id: Uuid, paths: Vec<PathBuf>) -> Result<Value, String> {
    ensure_selected(&app, &paths)?;
    if paths.iter().any(|path| !path.is_file()) {
        return Err("Choose files for browser sharing".to_owned());
    }
    let room = app.state::<browser_share::Shares>().current().await
        .filter(|room| room.id == room_id).ok_or("Open a browser share session first")?;
    room.add(paths).await
}

#[tauri::command]
async fn share_retry_save(app: AppHandle, room_id: Uuid, id: Uuid) -> Result<bool, String> {
    let room = app.state::<browser_share::Shares>().current().await
        .filter(|room| room.id == room_id).ok_or("Open a browser share session first")?;
    Ok(room.retry_save(id).await)
}

#[tauri::command]
async fn share_message(app: AppHandle, room_id: Uuid, text: String) -> Result<Value, String> {
    let room = app.state::<browser_share::Shares>().current().await
        .filter(|room| room.id == room_id).ok_or("Open a browser share session first")?;
    Ok(json!(room.message(&text)))
}

#[tauri::command]
async fn conversation_records(app: AppHandle, peer_id: String, query: String, offset: u32) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.conversation(&peer_id, &query, offset))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn transfer_rows(app: AppHandle, filters: incoming::TransferFilters) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    let active = if filters.needs_active() {
        let (_, sends) = app.state::<jobs::Jobs>().snapshot();
        sends.into_iter().map(serde_json::to_value)
            .chain(receiver.active_records().into_iter().map(serde_json::to_value))
            .collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
    } else {
        Vec::new()
    };
    tauri::async_runtime::spawn_blocking(move || receiver.transfer_rows(filters, &active))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn remove_transfer_record(app: AppHandle, id: String) -> Result<(), String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.remove_record(&id))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn preview_transfer_file(app: AppHandle, id: String) -> Result<String, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || transfer_files::preview(&receiver.transfer_path(&id)?))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn copy_transfer_image(window: tauri::WebviewWindow, app: AppHandle, id: String) -> Result<bool, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let sequence = app.state::<ClipboardRequest>().sequence.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    tauri::async_runtime::spawn_blocking(move || {
        let receiver = app.state::<Arc<incoming::Receiver>>();
        let image = desktop_clipboard::ClipboardImage::read(&receiver.transfer_path(&id)?)?;
        let clipboard = app.state::<ClipboardRequest>();
        let _write = clipboard.write.lock().map_err(|error| error.to_string())?;
        if clipboard.sequence.load(Ordering::Acquire) != sequence {
            return Ok(false);
        }
        image.copy(owner)?;
        Ok(true)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn copy_clipboard_text(window: tauri::WebviewWindow, text: String) -> Result<(), String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let app = window.app_handle().clone();
    let sequence = app.state::<ClipboardRequest>().sequence.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    tauri::async_runtime::spawn_blocking(move || {
        let clipboard = app.state::<ClipboardRequest>();
        let _write = clipboard.write.lock().map_err(|error| error.to_string())?;
        if clipboard.sequence.load(Ordering::Acquire) == sequence {
            desktop_clipboard::copy_text(owner, &text)?;
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn clipboard_file_selection(window: tauri::WebviewWindow) -> Result<Vec<PathBuf>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        let paths = desktop_clipboard::selected_paths(owner)?;
        remember_paths(window.app_handle(), paths)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn send_pasted_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let header = |key| request.headers().get(key).and_then(|header| header.to_str().ok()).map(str::to_owned);
    let mime = header("x-locallink-image").ok_or("Missing image format")?;
    let peer = header("x-locallink-peer").ok_or("Missing destination device")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Expected image bytes".to_owned()) };
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Paste an image up to 32 MiB".to_owned());
    }
    let bytes = bytes.clone();
    let root = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let (image, files) = tauri::async_runtime::spawn_blocking(move || {
        let image = desktop_clipboard::PastedImage::stage(&root, &mime, &bytes)?;
        let files = selection::collect(vec![image.path.clone()])?;
        Ok::<_, String>((image, files))
    }).await.map_err(|error| error.to_string())??;
    let job = start_file_send(app, peer, files, None).await?;
    image.retain();
    Ok(job)
}

#[tauri::command]
async fn recycle_received_files(app: AppHandle, ids: Vec<String>) -> Result<Value, String> {
    if ids.is_empty() || ids.len() > 1000 {
        return Err("Invalid file selection".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<ReceivedCleanup>();
        let _guard = gate.0.try_lock().map_err(|_| "Wait for the current cleanup to finish")?;
        let receiver = app.state::<Arc<incoming::Receiver>>();
        let mut unique = HashSet::new();
        let mut rows = Vec::new();
        for id in ids {
            if unique.insert(id.clone()) {
                let record = receiver.received_record(&id)?;
                let path = record["path"].as_str().map(PathBuf::from).ok_or("Invalid received file path")?;
                let name = record["name"].as_str().unwrap_or(&id).to_owned();
                rows.push((id, name, path, record));
            }
        }
        let detail = rows.iter().map(|(_, name, path, _)| format!("{name}\n{}", path.display()))
            .collect::<Vec<_>>().join("\n\n");
        if !app.dialog().message(format!("Move selected files to the Recycle Bin?\n\n{detail}"))
            .title("LocalLink").buttons(MessageDialogButtons::OkCancel).blocking_show()
        {
            return Ok(json!({ "cancelled": true, "count": 0, "errors": [] }));
        }
        let mut errors = Vec::new();
        let mut count = 0;
        for (id, name, path, record) in rows {
            let removed = transfer_files::recycle_received(&path, record["diskIdentity"].as_str())
                .and_then(|()| receiver.mark_received_removed(&id, &path));
            match removed {
                Ok(()) => count += 1,
                Err(error) => errors.push(format!("{name}: {error}")),
            }
        }
        Ok(json!({ "count": count, "errors": errors }))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_transfer_file(app: AppHandle, id: String, reveal: bool) -> Result<(), String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || shell_files::open(&receiver.transfer_path(&id)?, reveal))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn device_history(app: AppHandle, filters: Value) -> Result<Value, String> {
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || receiver.device_history(filters))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_received_folder(app: AppHandle) -> Result<(), String> {
    let directory = app.state::<Arc<incoming::Receiver>>().directory();
    tauri::async_runtime::spawn_blocking(move || desktop_lifecycle::open_received(directory))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn change_receive_directory(app: AppHandle, path: Option<PathBuf>) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = match path {
            Some(path) => path,
            None => match app.dialog().file().blocking_pick_folder().and_then(|chosen| chosen.into_path().ok()) {
                Some(path) => path,
                None => return Ok(None),
            },
        };
        let _shared = app.state::<browser_share::Shares>().pause()?;
        let receiver = app.state::<Arc<incoming::Receiver>>();
        let _paused = receiver.pause()?;
        receiver.change_directory(&path).map(Some)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn choose_search_folder(app: AppHandle) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        match app.dialog().file().blocking_pick_folder().and_then(|folder| folder.into_path().ok()) {
            Some(path) => with_search(&app, |search| search.set_folder(&path)).map(Some),
            None => Ok(None),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn set_search_index(app: AppHandle, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || with_search(&app, |search| search.set_index(enabled)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn search_local(app: AppHandle, query: String) -> Result<search::Search, String> {
    tauri::async_runtime::spawn_blocking(move || with_search(&app, |search| search.find(&query)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn select_search_result(app: AppHandle, path: PathBuf) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = with_search(&app, |search| search.select(&path))?;
        remember_paths(&app, vec![selected])
    })
    .await
    .map_err(|error| error.to_string())?
}

fn with_search<T>(app: &AppHandle, run: impl FnOnce(&mut search_state::LocalSearch) -> Result<T, String>) -> Result<T, String> {
    let state = app.state::<NativeSearch>();
    let mut state = state.0.lock().map_err(|error| error.to_string())?;
    run(state.as_mut().map_err(|error| error.clone())?)
}

fn with_update<T>(app: &AppHandle, run: impl FnOnce(&mut update::Status) -> Result<T, String>) -> Result<T, String> {
    let state = app.state::<NativeUpdate>();
    let mut state = state.0.lock().map_err(|error| error.to_string())?;
    run(&mut state)
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_update(&app, |status| {
            if status.checking || status.downloading || status.applying {
                return Err("An update is already in progress".to_owned());
            }
            status.checking = true;
            Ok(())
        })?;
        let result = update::check(&app.package_info().version.to_string());
        with_update(&app, |status| {
            status.checking = false;
            let candidate = result?;
            if candidate != status.candidate {
                status.staged = None;
                status.downloaded = 0;
            }
            status.candidate = candidate;
            status.checked = true;
            status.error = None;
            Ok(())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn download_update(app: AppHandle) -> Result<(), String> {
    let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let candidate = with_update(&app, |status| {
        if status.checking || status.downloading || status.applying || status.staged.is_some() {
            return Err("An update is already in progress".to_owned());
        }
        let candidate = status.candidate.clone().ok_or("No new update is ready to download")?;
        status.downloading = true;
        status.downloaded = 0;
        status.error = None;
        Ok(candidate)
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = update::download(&candidate, &data, |bytes| {
            let _ = with_update(&app, |status| {
                status.downloaded = bytes;
                Ok(())
            });
        });
        let _ = with_update(&app, |status| {
            status.downloading = false;
            match result {
                Ok(staged) => status.staged = Some(staged),
                Err(error) => status.error = Some(error),
            }
            Ok(())
        });
    });
    Ok(())
}

#[tauri::command]
async fn apply_update(app: AppHandle) -> Result<Value, String> {
    let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let target = std::env::current_exe().map_err(|error| error.to_string())?;
    let (result, _paused, _paused_share, _paused_jobs) = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || {
            let paused = app.state::<Arc<incoming::Receiver>>().pause()?;
            let paused_share = app.state::<browser_share::Shares>().pause()?;
            let paused_jobs = app.state::<jobs::Jobs>().pause()?;
            let staged = with_update(&app, |status| {
                if status.checking || status.downloading || status.applying {
                    return Err("An update is already in progress".to_owned());
                }
                let staged = status.staged.take().ok_or("Download and verify a Tauri update first")?;
                status.applying = true;
                Ok(staged)
            })?;
            let result = update::apply(&staged, &target, &data);
            if result.is_err() {
                with_update(&app, |status| {
                    status.staged = Some(staged);
                    status.applying = false;
                    Ok(())
                })?;
            }
            result.map(|id| (id, paused, paused_share, paused_jobs))
        }
    })
    .await
    .map_err(|error| error.to_string())??;
    app.exit(0);
    Ok(json!({ "id": result }))
}

fn remember_paths(app: &AppHandle, paths: Vec<PathBuf>) -> Result<Vec<PathBuf>, String> {
    let paths: Vec<_> = paths.into_iter().filter(|path| path.is_file() || path.is_dir()).collect();
    let selected = app.state::<SelectedFiles>();
    let mut selected = selected.0.lock().map_err(|error| error.to_string())?;
    selected.extend(paths.iter().cloned());
    Ok(paths)
}

#[tauri::command]
async fn pick_files(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = app.dialog().file().blocking_pick_files().unwrap_or_default();
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        remember_paths(
            &app,
            paths.into_iter().filter_map(|path| path.into_path().ok()).collect(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = app.dialog().file().blocking_pick_folder();
        match folder.and_then(|folder| folder.into_path().ok()) {
            Some(path) => remember_paths(&app, vec![path]),
            None => Ok(Vec::new()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn ensure_selected(app: &AppHandle, paths: &[PathBuf]) -> Result<(), String> {
    let selected = app.state::<SelectedFiles>();
    let selected = selected.0.lock().map_err(|error| error.to_string())?;
    if paths.is_empty() || paths.iter().any(|path| !selected.contains(path)) {
        return Err("Select the files again before sending".to_owned());
    }
    Ok(())
}

#[tauri::command]
async fn send_files(app: AppHandle, peer_id: String, paths: Vec<PathBuf>) -> Result<Value, String> {
    ensure_selected(&app, &paths)?;
    let files = tauri::async_runtime::spawn_blocking(move || selection::collect(paths))
        .await
        .map_err(|error| error.to_string())??;
    start_file_send(app, peer_id, files, None).await
}

async fn start_file_send(
    app: AppHandle, peer_id: String, files: Vec<selection::TransferFile>, previous: Option<file_send::PreviousReceipt>,
) -> Result<Value, String> {
    let plan = route_to(&app, &peer_id).await?;
    let batch = Arc::new(file_send::Batch::new(&peer_id, files, &plan.target));
    spawn_job(app, &peer_id, batch, |batch| async move {
        file_send::send(batch, plan.identity, plan.target, plan.info, previous).await
    }).await
}

async fn route_to(app: &AppHandle, peer: &str) -> Result<NativeSendPlan, String> {
    let info = app.state::<Arc<incoming::Receiver>>().announcement();
    let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
    let identity = tauri::async_runtime::spawn_blocking(move || identity::Identity::load(&data))
        .await.map_err(|error| error.to_string())??;
    let target = app.state::<peers::Peers>().target(peer, &identity, &info).await?;
    Ok(NativeSendPlan { identity, target, info })
}

async fn spawn_job<F, Task>(
    app: AppHandle,
    peer_id: &str,
    batch: Arc<file_send::Batch>,
    action: F,
) -> Result<Value, String>
where
    F: FnOnce(Arc<file_send::Batch>) -> Task + Send + 'static,
    Task: std::future::Future<Output = Result<(), String>> + Send + 'static,
{
    start_job(app, peer_id, batch, action, None)
}

type JobOutcome = (Vec<file_send::Record>, Option<String>);

fn start_job<F, Task>(
    app: AppHandle,
    peer_id: &str,
    batch: Arc<file_send::Batch>,
    action: F,
    outcome: Option<tokio::sync::oneshot::Sender<JobOutcome>>,
) -> Result<Value, String>
where
    F: FnOnce(Arc<file_send::Batch>) -> Task + Send + 'static,
    Task: std::future::Future<Output = Result<(), String>> + Send + 'static,
{
    let jobs = app.state::<jobs::Jobs>().inner().clone();
    let id = jobs.begin(peer_id, batch.clone())?;
    let receiver = app.state::<Arc<incoming::Receiver>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        let error = action(batch.clone()).await.err();
        batch.finish(error.as_deref());
        let records = batch.snapshot();
        let saved = tauri::async_runtime::spawn_blocking(move || {
            receiver.save_outgoing(&records)?;
            Ok::<_, String>(records)
        }).await.map_err(|error| error.to_string()).and_then(|result| result);
        match saved {
            Ok(records) => {
                if let Some(outcome) = outcome {
                    jobs.finish(id, error.clone(), Vec::new());
                    let _ = outcome.send((records, error));
                } else {
                    jobs.finish(id, error, Vec::new());
                }
            }
            Err(error) => jobs.finish(id, Some(format!("Could not save transfer history: {error}")), batch.snapshot()),
        }
    });
    Ok(json!(id))
}

#[tauri::command]
async fn import_profile(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let confirmed = app
            .dialog()
            .message("Close LocalLink Electron before selecting its profile. The profile is copied. After restarting this preview, it will use the imported identity. Keep Electron closed while using the same identity.")
            .title("Import Electron profile")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !confirmed {
            return Ok(Value::Null);
        }
        let Some(source) = app.dialog().file().blocking_pick_folder().and_then(|folder| folder.into_path().ok()) else {
            return Ok(Value::Null);
        };
        let data = app.path().app_local_data_dir().map_err(|error| error.to_string())?;
        let _paused = app.state::<Arc<incoming::Receiver>>().pause()?;
        let _paused_share = app.state::<browser_share::Shares>().pause()?;
        let _paused_jobs = app.state::<jobs::Jobs>().pause()?;
        profile::capture(&source, &data, identity::validate_profile)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn start_discovery(
    app: AppHandle, data: PathBuf, service: discovery::Service,
    tx: tokio::sync::mpsc::Sender<Value>, mut rx: tokio::sync::mpsc::Receiver<Value>,
) {
    tauri::async_runtime::spawn(async move {
        let info = app.state::<Arc<incoming::Receiver>>().announcement();
        let identity = match tauri::async_runtime::spawn_blocking(move || identity::Identity::load(&data)).await {
            Ok(Ok(identity)) => identity,
            Ok(Err(error)) => {
                service.set_warning(Some(error));
                return;
            }
            Err(error) => {
                service.set_warning(Some(error.to_string()));
                return;
            }
        };
        tauri::async_runtime::spawn(async move {
            let mut peers = Vec::with_capacity(32);
            while rx.recv_many(&mut peers, 32).await != 0 {
                let directory = app.state::<peers::Peers>();
                for observation in peers.drain(..) {
                    directory.observe(observation, false);
                }
            }
        });
        service.run(identity, info, tx).await;
    });
}

fn match_legacy_window_size(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let cursor = window.cursor_position()?;
    let Some(monitor) = window.monitor_from_point(cursor.x, cursor.y)?.or(window.current_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let width = (f64::from(area.size.width) / scale * 0.9).floor().min(1200.0);
    let height = (f64::from(area.size.height) / scale * 0.9).floor().min(800.0);
    let size = tauri::LogicalSize::new(width, height).to_physical::<u32>(scale);
    window.set_min_size(Some(tauri::LogicalSize::new(width.min(860.0), height.min(600.0)).to_physical::<u32>(scale)))?;
    window.set_size(size)?;
    window.set_position(tauri::PhysicalPosition::new(
        area.position.x + (i64::from(area.size.width) - i64::from(size.width)) as i32 / 2,
        area.position.y + (i64::from(area.size.height) - i64::from(size.height)) as i32 / 2,
    ))
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "--mcp-inbox") {
        let Some(database) = args.next().map(PathBuf::from).filter(|path| path.is_absolute()) else {
            eprintln!("Pass the absolute LocalLink inbox database path");
            std::process::exit(2);
        };
        if let Err(error) = inbox_mcp::run(&database) {
            eprintln!("LocalLink inbox MCP: {error}");
            std::process::exit(1);
        }
        return;
    }
    if tauri::webview_version().is_err() {
        missing_webview();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SelectedFiles::default())
        .manage(ReceivedCleanup::default())
        .manage(ClipboardRequest::default())
        .manage(NativeUpdate::default())
        .manage(jobs::Jobs::default())
        .manage(browser_share::Shares::default())
        .manage(desktop_lifecycle::DesktopLifecycle::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = match_legacy_window_size(&window);
            }
            let data = app.path().app_local_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            app.manage(NativeSearch(Mutex::new(search_state::LocalSearch::open(&data, &cache))));
            let (peer_tx, peer_rx) = tokio::sync::mpsc::channel::<Value>(64);
            let (receiver, listener) = tauri::async_runtime::block_on(receive_boot::start(&data, peer_tx.clone()))
                .map_err(std::io::Error::other)?;
            let own = receiver.announcement()["fingerprint"].as_str().ok_or_else(|| std::io::Error::other("Missing receiver identity"))?.to_owned();
            app.manage(peers::Peers::new(own));
            app.manage(receiver.clone());
            desktop_lifecycle::DesktopLifecycle::install(app.handle(), &receiver).map_err(std::io::Error::other)?;
            let bridge = tauri::async_runtime::block_on(agent_bridge::Bridge::start(app.handle().clone(), &receiver));
            app.manage(bridge);
            app.manage(Mutex::new(listener));
            let (discovery, service) = discovery::Discovery::new();
            app.manage(discovery);
            start_discovery(app.handle().clone(), data, service, peer_tx, peer_rx);
            Ok(())
        })
        .on_window_event(|window, event| {
            desktop_lifecycle::DesktopLifecycle::window_event(window, event);
            if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Ok(paths) = remember_paths(window.app_handle(), paths.clone()) {
                    let _ = window.emit("preview-files-dropped", paths);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot, shell_window_control, shell_window_state, login_start_preference, shell_bootstrap, save_shell_preference, inbox_mcp_config, inbox_scope, inbox_grant, rediscover, discover, edit_device, search_device_files, pick_files, pick_folder, send_files, decide, cancel, retry, import_profile, send_text, pair, set_trust, start_share, stop_share, share_add, share_retry_save, share_message, conversation_records, transfer_rows, remove_transfer_record, preview_transfer_file, copy_transfer_image, copy_clipboard_text, clipboard_file_selection, send_pasted_image, recycle_received_files, open_transfer_file, device_history, open_received_folder, change_receive_directory, choose_search_folder, set_search_index, search_local, select_search_result, check_update, download_update, apply_update
        ])
        .build(tauri::generate_context!())
        .expect("cannot initialize LocalLink")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Ok(bridge) = app.state::<Result<agent_bridge::Bridge, String>>().inner() {
                    bridge.stop();
                }
                app.state::<discovery::Discovery>().stop();
                app.state::<browser_share::Shares>().shutdown();
                if let Ok(mut listener) = app.state::<Mutex<incoming::Listener>>().lock() {
                    listener.request_stop();
                }
                app.state::<jobs::Jobs>().shutdown();
                let _ = with_search(app, |search| {
                    search.stop();
                    Ok(())
                });
            }
        });
}


fn missing_webview() {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(window: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
    }
    let text: Vec<_> = "LocalLink needs the Microsoft Edge WebView2 Runtime. Open the official download page? If this PC is offline, deploy WebView2 separately or use LocalLink Electron."
        .encode_utf16().chain([0]).collect();
    let title: Vec<_> = "LocalLink".encode_utf16().chain([0]).collect();
    // The buffers are NUL-terminated and remain valid for the duration of the call.
    let choice = unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x34) };
    if choice == 6 {
        let _ = std::process::Command::new("explorer.exe")
            .arg("https://developer.microsoft.com/microsoft-edge/webview2/")
            .spawn();
    }
}
