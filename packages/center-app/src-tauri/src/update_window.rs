//! The confirmation window of the update (menu bar "center を更新" > "X.Y.Z に更新…"), made when asked for like the settings
//! window. The screen is `../ui/update.html`: which Mac, from which version to which, that every session stops and comes
//! back, and the sessions at work. With a session at work (or when that cannot be found out) the update also needs the
//! user's word that they may stop, and `update_start` looks at the center again before it believes the screen.

use crate::center_query::{self, CenterInfo};
use crate::update::{self, Snapshot, Updater};
use crate::{log, update_view};
use serde_json::{json, Value};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "update";
pub const TITLE: &str = "center を更新";

/// Opens the window, or brings the open one to the front (read again: it may show an older state). A failure is logged only.
pub fn open(app: &AppHandle) {
    let window = match app.get_webview_window(LABEL) {
        Some(w) => {
            let _ = w.reload();
            let _ = w.unminimize();
            let _ = w.show();
            w
        }
        None => match WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("update.html".into()))
            .title(TITLE)
            .inner_size(480.0, 460.0)
            .build()
        {
            Ok(w) => w,
            Err(e) => {
                log::line(&format!("更新の確かめの window を作れない: {e}"));
                return;
            }
        },
    };
    if let Err(e) = window.set_focus() {
        log::line(&format!("更新の確かめの window を前面に出せない: {e}"));
    }
}

/// The name of this Mac as System Settings shows it.
fn host_name() -> String {
    let name = Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).stdin(Stdio::null()).output().ok();
    let name = name.filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    name.filter(|n| !n.is_empty()).unwrap_or_else(|| "この Mac".to_string())
}

fn state_label(state: &str) -> &'static str {
    match state {
        "working" => "作業中",
        "needs_input" => "入力待ち",
        "remote" => "remote の作業が途中",
        _ => "状態が分からない",
    }
}

/// Whether the update needs the word that sessions at work may stop: some are, or the center did not say.
fn needs_stop_ok(center: &Result<CenterInfo, String>) -> bool {
    center.as_ref().map_or(true, |c| !c.working.is_empty())
}

/// What the screen shows. `to` is null when there is nothing to update to.
fn view(host: &str, s: &Snapshot, center: &Result<CenterInfo, String>) -> Value {
    let working: Vec<Value> = center.iter().flat_map(|c| &c.working).map(|w| json!({ "name": w.name, "state": state_label(&w.state) })).collect();
    json!({
        "host": host,
        "from": center.as_ref().map_or(s.center.unwrap_or(s.app), |c| c.version).to_string(),
        "to": s.newer().filter(|_| !s.busy).map(|l| l.version.to_string()),
        "working": working,
        "workingError": center.as_ref().err(),
        "needsStopOk": needs_stop_ok(center),
    })
}

/// Starts the update the user confirmed. `center` is what the center says now: a session may have begun to work since
/// the screen was drawn. The error is `{ message }`, with `again: true` when the screen is to be drawn and confirmed again.
fn start(updater: &Arc<Updater>, version: &str, stop_ok: bool, center: &Result<CenterInfo, String>) -> Result<(), Value> {
    if needs_stop_ok(center) && !stop_ok {
        return Err(json!({ "again": true, "message": "作業中の session が在るか、確かめられない。もう 1 度確かめる。" }));
    }
    let names: Vec<String> = center.iter().flat_map(|c| &c.working).map(|w| w.name.clone()).collect();
    updater.start(version, &names).map_err(|r| json!({ "message": r.message }))
}

fn updater_of(app: &AppHandle) -> Result<Arc<Updater>, String> {
    update::of(app).ok_or_else(|| "この app では更新できない（理由は center-app.log）".to_string())
}

#[tauri::command]
pub async fn update_load(app: AppHandle) -> Result<Value, String> {
    let updater = updater_of(&app)?;
    // Not on the main thread: the center may take seconds to answer.
    tauri::async_runtime::spawn_blocking(move || view(&host_name(), &updater.snapshot(), &center_query::ask())).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_start(app: AppHandle, version: String, stop_ok: bool) -> Result<(), Value> {
    let updater = updater_of(&app).map_err(|message| json!({ "message": message }))?;
    tauri::async_runtime::spawn_blocking(move || start(&updater, &version, stop_ok, &center_query::ask()))
        .await
        .map_err(|e| json!({ "message": e.to_string() }))?
}

/// How far the update is: `{ busy, text }`. The app (and this window) is gone in the middle of one that goes well.
#[tauri::command]
pub async fn update_progress(app: AppHandle) -> Result<Value, String> {
    let s = updater_of(&app)?.snapshot();
    Ok(json!({ "busy": s.busy, "text": update_view::last(&s, usize::MAX) }))
}

#[tauri::command]
pub fn update_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::center_query::WorkingSession;
    use crate::update_release::tests::release;
    use crate::update_release::Version;
    use crate::update_run::tests::{wait_for, TestDir};
    use crate::update_view::tests::{found, idle};

    fn center(working: &[(&str, &str)]) -> Result<CenterInfo, String> {
        let working = working.iter().map(|(n, s)| WorkingSession { name: n.to_string(), state: s.to_string() }).collect();
        Ok(CenterInfo { version: Version::parse("0.1.79").unwrap(), working })
    }

    #[test]
    fn the_screen_names_the_mac_the_versions_and_the_sessions() {
        let s = Snapshot { checked: found("0.1.81"), ..idle() };
        assert_eq!(
            view("test-mac", &s, &center(&[("a", "working"), ("b", "needs_input"), ("c", "unknown"), ("d", "remote"), ("e", "new-word")])),
            json!({
                "host": "test-mac", "from": "0.1.79", "to": "0.1.81", "workingError": null, "needsStopOk": true,
                "working": [
                    { "name": "a", "state": "作業中" }, { "name": "b", "state": "入力待ち" }, { "name": "c", "state": "状態が分からない" },
                    { "name": "d", "state": "remote の作業が途中" }, { "name": "e", "state": "状態が分からない" },
                ],
            })
        );
        let v = view("test-mac", &s, &center(&[]));
        assert_eq!((&v["needsStopOk"], &v["working"]), (&json!(false), &json!([])));
        // the center did not say: as with a session at work
        let v = view("test-mac", &s, &Err("x".into()));
        assert_eq!((&v["needsStopOk"], &v["workingError"], &v["from"]), (&json!(true), &json!("x"), &json!("0.1.80")));
        // nothing to update to
        assert_eq!(view("m", &idle(), &center(&[]))["to"], Value::Null);
        assert_eq!(view("m", &Snapshot { checked: found("0.1.80"), ..idle() }, &Err("x".into()))["to"], Value::Null);
        assert_eq!(view("m", &Snapshot { busy: true, ..s }, &center(&[]))["to"], Value::Null);
    }

    #[test]
    fn sessions_at_work_are_only_stopped_with_the_users_word() {
        let t = TestDir::new();
        let script = t.0.join("bundled.sh");
        std::fs::write(&script, "#!/bin/bash\ncd \"$(dirname \"$0\")\"\necho \"$*\" > args\necho '{\"state\":\"failed\",\"to\":\"0.1.81\"}' > status.json\n").unwrap();
        let dir = t.0.join("d");
        let fetch = Box::new(|| Ok(release("0.1.81").to_string()));
        let updater = Arc::new(Updater::new(Version::parse("0.1.80").unwrap(), dir.clone(), script, fetch, Box::new(|| {})));
        updater.check().unwrap();
        for c in [center(&[("a", "unknown")]), Err("x".into())] {
            assert_eq!(start(&updater, "0.1.81", false, &c).unwrap_err()["again"], true);
        }
        assert!(!dir.exists(), "nothing was started");
        // the refusals of the updater reach the screen
        let e = start(&updater, "0.1.82", true, &center(&[])).unwrap_err();
        assert!(e["message"].as_str().unwrap().contains("0.1.82") && e.get("again").is_none());

        let args = |stop_ok: bool, c: Result<CenterInfo, String>| {
            let _ = std::fs::remove_file(dir.join("status.json"));
            start(&updater, "0.1.81", stop_ok, &c).unwrap();
            wait_for("the end of the updater", || !updater.snapshot().busy);
            std::fs::read_to_string(dir.join("args")).unwrap().trim().to_string()
        };
        assert!(args(true, center(&[("a", "working"), ("b", "remote")])).ends_with(" --working a,b"));
        assert!(!args(false, center(&[])).contains("--working"));
        assert!(!args(true, Err("x".into())).contains("--working"));
    }
}
