use crate::incoming::Receiver;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WindowEvent,
};
use tokio::sync::mpsc;

const TRAY: &str = "locallink-desktop";

#[derive(Default)]
pub struct DesktopLifecycle {
    background: AtomicBool,
    open_after_receive: AtomicBool,
    maximized: AtomicBool,
    quitting: AtomicBool,
}

impl DesktopLifecycle {
    pub fn install(app: &AppHandle, receiver: &Arc<Receiver>) -> Result<(), String> {
        let lifecycle = app.state::<Self>();
        lifecycle.set_preference(
            "locallink.runInBackground",
            &receiver
                .setting("locallink.runInBackground")?
                .unwrap_or_default(),
        );
        lifecycle.set_preference(
            "locallink.openAfterReceive",
            &receiver
                .setting("locallink.openAfterReceive")?
                .unwrap_or_default(),
        );
        let locale = receiver.setting("locallink.language")?;
        let mut tray = TrayIconBuilder::with_id(TRAY)
            .tooltip("LocalLink")
            .show_menu_on_left_click(false)
            .menu(&tray_menu(
                app,
                locale.as_ref().and_then(Value::as_str).unwrap_or("en"),
            )?)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "show" => show(app),
                "received" => {
                    let folder = app.state::<Arc<Receiver>>().directory();
                    if let Err(error) = open_received(folder) {
                        let _ = app.emit("locallink-desktop-error", error);
                    }
                }
                "quit" => Self::quit(app),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    let app = tray.app_handle();
                    if let Some(window) = app.get_webview_window("main") {
                        if window.is_visible().unwrap_or_default()
                            && !window.is_minimized().unwrap_or_default()
                        {
                            let _ = window.hide();
                        } else {
                            show(app);
                        }
                    }
                }
            });
        if let Some(icon) = app.default_window_icon() {
            tray = tray.icon(icon.clone());
        }
        tray.build(app).map_err(display)?;

        let (results, input) = mpsc::unbounded_channel();
        receiver.publish_transfer_results(results);
        tauri::async_runtime::spawn(deliver_results(app.clone(), input));
        Ok(())
    }

    pub fn set_preference(&self, key: &str, value: &Value) {
        match key {
            "locallink.runInBackground" => self.background.store(value == true, Ordering::Release),
            "locallink.openAfterReceive" => self
                .open_after_receive
                .store(value == true, Ordering::Release),
            _ => {}
        }
    }

    pub fn localize(app: &AppHandle, locale: &str) -> Result<(), String> {
        if let Some(tray) = app.tray_by_id(TRAY) {
            tray.set_menu(Some(tray_menu(app, locale)?))
                .map_err(display)?;
        }
        Ok(())
    }

    pub fn quit(app: &AppHandle) {
        let state = app.state::<Self>();
        if !state.quitting.swap(true, Ordering::AcqRel) {
            app.exit(0);
        }
    }

    pub fn window_event(window: &tauri::Window, event: &WindowEvent) {
        let Some(state) = window.try_state::<Self>() else {
            return;
        };
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                if state.quitting.load(Ordering::Acquire) {
                    return;
                }
                api.prevent_close();
                if state.background.load(Ordering::Acquire) {
                    if let Err(error) = window.hide() {
                        let _ = window.emit("locallink-desktop-error", error.to_string());
                    }
                } else {
                    Self::quit(window.app_handle());
                }
            }
            WindowEvent::Resized(_) => {
                if let Ok(maximized) = window.is_maximized() {
                    if state.maximized.swap(maximized, Ordering::AcqRel) != maximized {
                        let _ = window
                            .emit("locallink-window-state", json!({ "maximized": maximized }));
                    }
                }
            }
            _ => {}
        }
    }
}

pub fn open_received(path: PathBuf) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(display)?;
    std::process::Command::new("explorer.exe")
        .arg(dunce::simplified(&path))
        .spawn()
        .map(|_| ())
        .map_err(display)
}

pub fn maximized(window: &WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(display)
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let result = window
            .unminimize()
            .and_then(|()| window.show())
            .and_then(|()| window.set_focus());
        if let Err(error) = result {
            let _ = window.emit("locallink-desktop-error", error.to_string());
        }
    }
}

fn tray_menu(app: &AppHandle, locale: &str) -> Result<Menu<tauri::Wry>, String> {
    let (show_text, folder_text, quit_text) = match locale {
        "zh-Hans" => ("打开 LocalLink", "打开接收目录", "退出 LocalLink"),
        "zh-Hant" => ("開啟 LocalLink", "開啟接收資料夾", "退出 LocalLink"),
        _ => ("Open LocalLink", "Open receive folder", "Quit LocalLink"),
    };
    let show = MenuItem::with_id(app, "show", show_text, true, None::<&str>).map_err(display)?;
    let received =
        MenuItem::with_id(app, "received", folder_text, true, None::<&str>).map_err(display)?;
    let separator = PredefinedMenuItem::separator(app).map_err(display)?;
    let quit = MenuItem::with_id(app, "quit", quit_text, true, None::<&str>).map_err(display)?;
    Menu::with_items(app, &[&show, &received, &separator, &quit]).map_err(display)
}

async fn deliver_results(app: AppHandle, mut input: mpsc::UnboundedReceiver<Value>) {
    let mut batches = TransferResults::default();
    while let Some(row) = input.recv().await {
        let Some((notice, reveal)) = batches.observe(&row) else {
            continue;
        };
        if let Some(notice) = notice {
            let _ = app.emit("locallink-transfer-notice", notice);
        }
        if let Some(path) = reveal.filter(|_| {
            app.state::<DesktopLifecycle>()
                .open_after_receive
                .load(Ordering::Acquire)
        }) {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = crate::shell_files::open(&path, true) {
                    let _ = app.emit("locallink-desktop-error", error);
                }
            });
        }
    }
}

#[derive(Default)]
struct TransferResults {
    batches: HashMap<String, BatchResult>,
}

struct BatchResult {
    records: HashSet<String>,
    success: u64,
    failed: bool,
    reveal: Option<PathBuf>,
    touched: Instant,
}

type TransferResult = (Option<Value>, Option<PathBuf>);

impl TransferResults {
    fn observe(&mut self, row: &Value) -> Option<TransferResult> {
        let status = row["status"].as_str()?;
        if !matches!(
            status,
            "delivered" | "received" | "failed" | "cancelled" | "rejected"
        ) {
            return None;
        }
        let completed = matches!(status, "delivered" | "received");
        let failed = status == "failed";
        let reveal = (status == "received")
            .then(|| row["path"].as_str().map(PathBuf::from))
            .flatten();
        let total = row["batchCount"].as_u64().unwrap_or(1);
        if total <= 1 {
            let notice =
                (completed || failed).then(|| json!({ "name": row["name"], "status": status }));
            return Some((notice, reveal));
        }

        let id = row["id"].as_str()?;
        let batch_id = row["batchId"].as_str()?;
        let now = Instant::now();
        self.batches
            .retain(|_, batch| now.duration_since(batch.touched) < Duration::from_secs(1800));
        let batch = self
            .batches
            .entry(batch_id.to_owned())
            .or_insert_with(|| BatchResult {
                records: HashSet::new(),
                success: 0,
                failed: false,
                reveal: None,
                touched: now,
            });
        if !batch.records.insert(id.to_owned()) {
            return None;
        }
        batch.touched = now;
        batch.success += u64::from(completed);
        batch.failed |= failed;
        if batch.reveal.is_none() {
            batch.reveal = reveal;
        }
        if batch.records.len() as u64 != total {
            return None;
        }

        let batch = self
            .batches
            .remove(batch_id)
            .expect("finished transfer batch");
        let notice = json!({ "total": total, "success": batch.success, "failed": batch.failed });
        Some((Some(notice), batch.reveal))
    }
}

fn display(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_a_completed_batch_once_and_reveals_one_received_file() {
        let mut results = TransferResults::default();
        let first = json!({ "id": "a", "batchCount": 2, "batchId": "batch", "status": "received", "path": "C:/file.txt" });
        assert!(results.observe(&first).is_none());
        assert!(results.observe(&first).is_none());
        let second = json!({ "id": "b", "batchCount": 2, "batchId": "batch", "status": "failed" });
        let (message, path) = results.observe(&second).unwrap();
        assert_eq!(
            message.unwrap(),
            json!({ "total": 2, "success": 1, "failed": true })
        );
        assert_eq!(path.unwrap(), PathBuf::from("C:/file.txt"));
    }
}
