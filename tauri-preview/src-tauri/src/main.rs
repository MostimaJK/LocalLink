#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assets;
mod browser_share;
mod discovery;
mod everything;
mod file_send;
mod identity;
mod incoming;
mod incoming_disk;
mod peers;
mod profile;
mod receive_boot;
mod registration;
mod search;
mod search_state;
mod selection;
mod update;
mod worker;

#[cfg(test)]
mod transport_fixture;

use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, path::PathBuf, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}};
use uuid::Uuid;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use worker::Worker;

#[derive(Default)]
struct SelectedFiles(Mutex<HashSet<PathBuf>>);

struct NativeSearch(Mutex<Result<search_state::LocalSearch, String>>);

#[derive(Default)]
struct NativeUpdate(Mutex<update::Status>);

#[derive(Default)]
struct NativeSends(Mutex<HashMap<String, Arc<file_send::Batch>>>);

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
    let receive = app.state::<Arc<incoming::Receiver>>();
    let mut receive_offers = receive.offers();
    let share = app.state::<browser_share::Shares>().current().await;
    if let Some(room) = &share {
        receive_offers.extend(room.offers());
    }
    let receive_records = receive.active_records();
    let native_records: Vec<_> = app.state::<NativeSends>().0.lock().map_err(|error| error.to_string())?
        .values().flat_map(|batch| batch.snapshot()).collect();
    let mut snapshot = call(app.clone(), "snapshot", Value::Null).await?;
    snapshot["share"] = json!(share.map(|room| room.snapshot()));
    snapshot["shareTls"] = json!(browser_share::tls_configured());
    if let Some(warning) = app.state::<discovery::Discovery>().warning() {
        snapshot["warning"] = json!(warning);
    }
    if let Some(offers) = snapshot["offers"].as_array_mut() {
        offers.extend(receive_offers);
    }
    if let Some(records) = snapshot["transfers"].as_array_mut() {
        let mut known: HashSet<String> = records.iter().filter_map(|record| record["id"].as_str().map(str::to_owned)).collect();
        for record in native_records.into_iter()
            .map(serde_json::to_value).chain(receive_records.into_iter().map(serde_json::to_value))
        {
            let record = record.map_err(|error| error.to_string())?;
            if record["id"].as_str().is_some_and(|id| known.insert(id.to_owned())) {
                records.push(record);
            }
        }
        records.sort_by_key(|record| std::cmp::Reverse(record["startedAt"].as_u64().unwrap_or_default()));
    }
    let handle = app.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let receiver = handle.state::<Arc<incoming::Receiver>>();
        snapshot["peers"] = json!(handle.state::<peers::Peers>().snapshot(&receiver)?);
        snapshot["shareAddresses"] = json!(browser_share::addresses());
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
    app.state::<peers::Peers>().observe(peer, true).ok_or("Not a compatible nearby device")?;
    snapshot(app).await
}

#[tauri::command]
async fn decide(app: AppHandle, id: String, accept: bool) -> Result<Value, String> {
    if let Ok(key) = Uuid::parse_str(&id) {
        if app.state::<Arc<incoming::Receiver>>().decide(key, accept) {
            return Ok(Value::Null);
        }
        if let Some(room) = app.state::<browser_share::Shares>().current().await {
            if room.decide(key, accept) {
                return Ok(Value::Null);
            }
        }
    }
    call(app, "decide", json!({ "id": id, "accept": accept })).await
}

#[tauri::command]
async fn cancel(app: AppHandle, id: String) -> Result<Value, String> {
    if let Ok(native_id) = Uuid::parse_str(&id) {
        if app.state::<Arc<incoming::Receiver>>().cancel_record(native_id) {
            return Ok(json!(true));
        }
        let state = app.state::<NativeSends>();
        let active = state.0.lock().map_err(|error| error.to_string())?;
        if let Some(batch) = active.values().find(|batch| batch.contains(native_id)) {
            batch.cancel();
            return Ok(json!(true));
        }
    }
    call(app, "cancel", json!({ "id": id })).await
}

#[tauri::command]
async fn retry(app: AppHandle, id: String) -> Result<Value, String> {
    let source: RetrySource = serde_json::from_value(call(app.clone(), "retry_source", json!({ "id": id })).await?)
        .map_err(|error| error.to_string())?;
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
async fn device_history(app: AppHandle, filters: Value) -> Result<Value, String> {
    call(app, "device_history", filters).await
}

#[tauri::command]
async fn open_received_folder(app: AppHandle) -> Result<(), String> {
    let snapshot = call(app, "snapshot", Value::Null).await?;
    let directory = snapshot["receiveDir"].as_str().ok_or("Receive folder unavailable")?;
    std::process::Command::new("explorer.exe")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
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
    let (result, _paused, _paused_share) = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || {
            let paused = app.state::<Arc<incoming::Receiver>>().pause()?;
            let paused_share = app.state::<browser_share::Shares>().pause()?;
            let staged = with_update(&app, |status| {
                if status.checking || status.downloading || status.applying {
                    return Err("An update is already in progress".to_owned());
                }
                let staged = status.staged.take().ok_or("Download and verify a Tauri update first")?;
                status.applying = true;
                Ok(staged)
            })?;
            let worker = app.state::<Worker>();
            let result = worker.request("begin_update", Value::Null).and_then(|_| {
                let result = update::apply(&staged, &target, &data);
                if result.is_err() {
                    let _ = worker.request("end_update", Value::Null);
                }
                result
            });
            if result.is_err() {
                with_update(&app, |status| {
                    status.staged = Some(staged);
                    status.applying = false;
                    Ok(())
                })?;
            }
            result.map(|id| (id, paused, paused_share))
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
    selected.clear();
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
    let reserved = call(app.clone(), "begin_native_job", json!({ "peerId": peer_id })).await?;
    let id = reserved.as_str().ok_or("Missing transfer job ID")?.to_owned();
    app.state::<NativeSends>().0.lock().map_err(|error| error.to_string())?.insert(id.clone(), batch.clone());
    let job = id.clone();
    tauri::async_runtime::spawn(async move {
        let error = action(batch.clone()).await.err();
        batch.finish(error.as_deref());
        let saved = call(app.clone(), "finish_native_send", json!({
            "jobId": job, "records": batch.snapshot(), "error": error,
        })).await;
        if saved.is_ok() {
            if let Ok(mut active) = app.state::<NativeSends>().0.lock() {
                active.remove(&job);
            }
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
        let worker = app.state::<Worker>();
        let _paused = app.state::<Arc<incoming::Receiver>>().pause()?;
        let _paused_share = app.state::<browser_share::Shares>().pause()?;
        worker.request("begin_profile_import", Value::Null)?;
        let result = profile::capture(&source, &data, identity::validate_profile);
        let _ = worker.request("end_profile_import", Value::Null);
        result
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn call(app: AppHandle, method: &'static str, args: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Worker>().request(method, args)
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

fn main() {
    if tauri::webview_version().is_err() {
        missing_webview();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SelectedFiles::default())
        .manage(NativeUpdate::default())
        .manage(NativeSends::default())
        .manage(browser_share::Shares::default())
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            app.manage(NativeSearch(Mutex::new(search_state::LocalSearch::open(&data, &cache))));
            let (peer_tx, peer_rx) = tokio::sync::mpsc::channel::<Value>(64);
            let (receiver, listener, worker) = tauri::async_runtime::block_on(receive_boot::start(&data, &cache, peer_tx.clone()))
                .map_err(std::io::Error::other)?;
            let own = receiver.announcement()["fingerprint"].as_str().ok_or_else(|| std::io::Error::other("Missing receiver identity"))?.to_owned();
            app.manage(peers::Peers::new(own));
            app.manage(receiver);
            app.manage(Mutex::new(listener));
            app.manage(worker);
            let (discovery, service) = discovery::Discovery::new();
            app.manage(discovery);
            start_discovery(app.handle().clone(), data, service, peer_tx, peer_rx);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Ok(paths) = remember_paths(window.app_handle(), paths.clone()) {
                    let _ = window.emit("preview-files-dropped", paths);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot, rediscover, discover, pick_files, pick_folder, send_files, decide, cancel, retry, import_profile, send_text, pair, set_trust, start_share, stop_share, share_add, share_retry_save, share_message, device_history, open_received_folder, choose_search_folder, set_search_index, search_local, select_search_result, check_update, download_update, apply_update
        ])
        .build(tauri::generate_context!())
        .expect("cannot initialize LocalLink")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<discovery::Discovery>().stop();
                app.state::<browser_share::Shares>().shutdown();
                if let Ok(mut listener) = app.state::<Mutex<incoming::Listener>>().lock() {
                    listener.request_stop();
                }
                if let Ok(active) = app.state::<NativeSends>().0.lock() {
                    for batch in active.values() {
                        batch.cancel();
                    }
                }
                let _ = with_search(app, |search| {
                    search.stop();
                    Ok(())
                });
                if let Some(worker) = app.try_state::<Worker>() {
                    worker.stop();
                }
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
