//! The menu bar item (tray, #18 = A). Two entries: "stop" and "settings".
//!
//! "Stop" stops the center and ends the app with status 0: launchd's KeepAlive is `SuccessfulExit: false`,
//! so a normal end is not restarted. "Settings" opens the settings window (`settings_window.rs`). No status display (#18).

use crate::{log, settings_window};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::AppHandle;

pub const ID_STOP: &str = "stop";
pub const ID_SETTINGS: &str = "settings";

/// The entries of the menu, in order: (id, label).
pub const ITEMS: [(&str, &str); 2] = [(ID_STOP, "止める"), (ID_SETTINGS, "設定")];

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Action {
    Stop,
    Settings,
}

/// The action of a menu entry id (None: not one of ours).
pub fn action_of(id: &str) -> Option<Action> {
    match id {
        ID_STOP => Some(Action::Stop),
        ID_SETTINGS => Some(Action::Settings),
        _ => None,
    }
}

/// The end status of the app for "stop": 0, so that launchd does not restart it.
pub const STOP_EXIT_CODE: i32 = 0;

fn run(app: &AppHandle, action: Action) {
    match action {
        // `exit` ends the runtime: `RunEvent::Exit` then stops the center (`center::stop`).
        Action::Stop => {
            log::line("menu: 止める");
            app.exit(STOP_EXIT_CODE);
        }
        Action::Settings => {
            log::line("menu: 設定");
            settings_window::open(app);
        }
    }
}

/// Puts the menu bar item up. A failure is logged only: the center keeps running without it.
pub fn setup(app: &AppHandle) {
    if let Err(e) = build(app) {
        log::line(&format!("menu bar の項目を作れない: {e}"));
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    for (id, label) in ITEMS {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    TrayIconBuilder::new()
        .icon(tauri::include_image!("icons/32x32.png"))
        .menu(&menu)
        .on_menu_event(|app, event| {
            if let Some(action) = action_of(event.id().as_ref()) {
                run(app, action);
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::center;

    #[test]
    fn menu_has_stop_and_settings_only() {
        let ids: Vec<&str> = ITEMS.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, [ID_STOP, ID_SETTINGS]);
        assert_eq!(ITEMS[0].1, "止める");
        assert_eq!(ITEMS[1].1, "設定");
    }

    #[test]
    fn menu_has_no_open_config_file_item() {
        // The "設定の file を開く" entry was removed (the user's decision, 2026-12-02).
        assert!(ITEMS.iter().all(|(id, label)| *id != "open-config" && !label.contains("file")));
        assert_eq!(action_of("open-config"), None);
    }

    #[test]
    fn every_item_has_an_action() {
        assert_eq!(action_of(ID_STOP), Some(Action::Stop));
        assert_eq!(action_of(ID_SETTINGS), Some(Action::Settings));
        for (id, _) in ITEMS {
            assert!(action_of(id).is_some());
        }
        assert_eq!(action_of("other"), None);
    }

    #[test]
    fn stop_ends_normally_so_launchd_does_not_restart() {
        // KeepAlive is `SuccessfulExit: false`: only a non-zero end is restarted.
        assert_eq!(STOP_EXIT_CODE, 0);
        assert_eq!(STOP_EXIT_CODE, center::exit_code_after_center(true));
    }
}
