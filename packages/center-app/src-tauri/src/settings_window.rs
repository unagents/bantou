//! The settings window (menu bar "設定"), made when asked for and gone when closed.
//!
//! The screen is the static page in `../ui` (`frontendDist`). It reads and writes the center's config through the
//! commands below (`settings.rs`) and can have the center started again (`center::restart`). The app stays an
//! accessory (no Dock icon): the window is brought to the front by `set_focus`, which activates the app.

use crate::{center, log, settings, update};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "settings";
pub const TITLE: &str = "bantou-center の設定";

/// Opens the settings window, or brings the open one to the front. A failure is logged only.
pub fn open(app: &AppHandle) {
    let window = match app.get_webview_window(LABEL) {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            w
        }
        None => match WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
            .title(TITLE)
            .inner_size(540.0, 720.0)
            .build()
        {
            Ok(w) => w,
            Err(e) => {
                log::line(&format!("設定の window を作れない: {e}"));
                return;
            }
        },
    };
    if let Err(e) = window.set_focus() {
        log::line(&format!("設定の window を前面に出せない: {e}"));
    }
}

/// The values of the screen (`settings::view`: the token itself is never sent).
#[tauri::command]
pub fn settings_load() -> Result<Value, String> {
    settings::load(&center::config_path())
}

/// Saves the items the screen sends (the changed ones). The error is `{ fields: { <field>: <message> } }` (the input) or `{ message }` (the file).
#[tauri::command]
pub fn settings_save(input: Value) -> Result<(), Value> {
    let input = settings::Input::from_value(&input).map_err(|message| json!({ "message": message }))?;
    match settings::save(&center::config_path(), &input) {
        Ok(()) => {
            log::line("設定を保存した");
            Ok(())
        }
        Err(settings::SaveError::Fields(fields)) => Err(json!({ "fields": fields })),
        Err(settings::SaveError::File(message)) => {
            log::line(&format!("設定を保存できない: {message}"));
            Err(json!({ "message": message }))
        }
    }
}

/// Stops the center and starts it again (it reads the config at start). Not on the main thread: stopping can take seconds.
#[tauri::command]
pub async fn center_restart(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || center::restart(&handle)).await.map_err(|e| e.to_string())??;
    // The center that came up may be another version (the app on the disk was replaced meanwhile).
    update::learn_center_version(&app);
    Ok(())
}
