#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod selection;
mod worker;

use serde_json::{json, Value};
use std::{collections::HashSet, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use worker::Worker;

#[derive(Default)]
struct SelectedFiles(Mutex<HashSet<PathBuf>>);

#[tauri::command]
async fn snapshot(app: AppHandle) -> Result<Value, String> {
    call(app, "snapshot", Value::Null).await
}

#[tauri::command]
async fn rediscover(app: AppHandle) -> Result<Value, String> {
    call(app, "rediscover", Value::Null).await
}

#[tauri::command]
async fn discover(app: AppHandle, address: String) -> Result<Value, String> {
    if address.parse::<std::net::Ipv4Addr>().is_err()
        && !address.parse::<std::net::SocketAddrV4>().is_ok_and(|endpoint| endpoint.port() != 0)
    {
        return Err("Enter an IPv4 address with an optional port".to_owned());
    }
    call(app, "discover", json!({ "address": address })).await
}

#[tauri::command]
async fn decide(app: AppHandle, id: String, accept: bool) -> Result<Value, String> {
    call(app, "decide", json!({ "id": id, "accept": accept })).await
}

#[tauri::command]
async fn cancel(app: AppHandle, id: String) -> Result<Value, String> {
    call(app, "cancel", json!({ "id": id })).await
}

#[tauri::command]
async fn retry(app: AppHandle, id: String) -> Result<Value, String> {
    call(app, "retry", json!({ "id": id })).await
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

#[tauri::command]
async fn send_files(app: AppHandle, peer_id: String, paths: Vec<PathBuf>) -> Result<Value, String> {
    {
        let selected = app.state::<SelectedFiles>();
        let selected = selected.0.lock().map_err(|error| error.to_string())?;
        if paths.is_empty() || paths.iter().any(|path| !selected.contains(path)) {
            return Err("Select the files again before sending".to_owned());
        }
    }
    let files = tauri::async_runtime::spawn_blocking(move || selection::collect(paths))
        .await
        .map_err(|error| error.to_string())??;
    call(app, "send", json!({ "peerId": peer_id, "files": files })).await
}

async fn call(app: AppHandle, method: &'static str, args: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Worker>().request(method, args)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn main() {
    if tauri::webview_version().is_err() {
        missing_webview();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SelectedFiles::default())
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            let cache = app.path().app_cache_dir()?;
            app.manage(Worker::start(&data, &cache));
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
            snapshot, rediscover, discover, pick_files, pick_folder, send_files, decide, cancel, retry
        ])
        .build(tauri::generate_context!())
        .expect("cannot initialize LocalLink")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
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
