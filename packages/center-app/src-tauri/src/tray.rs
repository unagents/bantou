//! The menu bar item (tray, #18 = A). The submenu "center を更新", then two entries: "stop" and "settings".
//!
//! The submenu (docs/design/center-update-button.md 3.3) shows the versions and the last result, asks GitHub when
//! "更新を確認" is pressed, and opens the confirmation window (`update_window.rs`). Its texts are made in `update_view.rs`;
//! `refresh` puts them up whenever the state of the update changes.
//!
//! "Stop" stops the center and ends the app with status 0: launchd's KeepAlive is `SuccessfulExit: false`,
//! so a normal end is not restarted. "Settings" opens the settings window (`settings_window.rs`). No status display (#18).

use crate::update_view::{self, Entry, MenuView};
use crate::{log, service, settings_window, update, update_window};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

pub const ID_STOP: &str = "stop";
pub const ID_SETTINGS: &str = "settings";
pub const ID_UPDATE_CHECK: &str = "update-check";
pub const ID_UPDATE: &str = "update";
const UPDATE_LABEL: &str = "center を更新";

/// The entries of the menu after the submenu, in order: (id, label).
pub const ITEMS: [(&str, &str); 2] = [(ID_STOP, "止める"), (ID_SETTINGS, "設定")];

/// Closing the manager is separate from explicitly stopping the system service.
const SYSTEM_ITEMS: [(&str, &str); 6] = [
    ("service-status", "サービスの状態を確認"),
    ("service-start", "center を起動…"),
    (ID_STOP, "center を停止…"),
    ("service-restart", "center を再起動…"),
    (ID_SETTINGS, "設定"),
    ("quit", "管理アプリを終了"),
];

fn items_for(system_service: bool) -> &'static [(&'static str, &'static str)] {
    if system_service { &SYSTEM_ITEMS } else { &ITEMS }
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Action {
    Stop,
    Settings,
    UpdateCheck,
    Update,
    ServiceStatus,
    ServiceStart,
    ServiceRestart,
    Quit,
}

/// The action of a menu entry id (None: not one of ours).
pub fn action_of(id: &str) -> Option<Action> {
    match id {
        ID_STOP => Some(Action::Stop),
        ID_SETTINGS => Some(Action::Settings),
        ID_UPDATE_CHECK => Some(Action::UpdateCheck),
        ID_UPDATE => Some(Action::Update),
        "service-status" => Some(Action::ServiceStatus),
        "service-start" => Some(Action::ServiceStart),
        "service-restart" => Some(Action::ServiceRestart),
        "quit" => Some(Action::Quit),
        _ => None,
    }
}

/// The end status of the app for "stop": 0, so that launchd does not restart it.
pub const STOP_EXIT_CODE: i32 = 0;

/// Authorization and launchctl must not block the GUI event loop.
fn run_service_action(action: service::Action) {
    std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        let result = service::perform(action);
        #[cfg(not(target_os = "macos"))]
        let result: Result<String, String> = Err("system LaunchDaemon の管理は macOS のみ".into());
        match result {
            Ok(message) => log::line(&format!("service {}: {message}", action.arg())),
            Err(why) => log::line(&format!("service {} を実行できない: {why}", action.arg())),
        }
    });
}

fn run(app: &AppHandle, action: Action) {
    match action {
        Action::ServiceStatus => run_service_action(service::Action::Status),
        Action::ServiceStart => run_service_action(service::Action::Start),
        Action::ServiceRestart => run_service_action(service::Action::Restart),
        Action::Quit => {
            log::line("menu: 管理アプリを終了（system service は止めない）");
            app.exit(STOP_EXIT_CODE);
        }
        Action::Stop if service::managing() => run_service_action(service::Action::Stop),
        // Legacy only: `RunEvent::Exit` stops the app's own child center.
        Action::Stop => {
            log::line("menu: 止める");
            app.exit(STOP_EXIT_CODE);
        }
        Action::Settings => {
            log::line("menu: 設定");
            settings_window::open(app);
        }
        Action::UpdateCheck => {
            log::line("menu: 更新を確認");
            update::check_from_menu(app);
        }
        // Only the window: the update starts there, after the confirmation.
        Action::Update => {
            log::line("menu: center を更新");
            update_window::open(app);
        }
    }
}

/// The entries of the submenu in order, with their ids (those that cannot be pressed have one too, never an action).
fn update_entries(view: &MenuView) -> [(&'static str, &Entry); 5] {
    [
        ("update-current", &view.current),
        ("update-latest", &view.latest),
        (ID_UPDATE_CHECK, &view.check),
        (ID_UPDATE, &view.update),
        ("update-last", &view.last),
    ]
}

/// A `&` in a menu text marks a shortcut key: doubled, it is shown.
fn menu_text(text: &str) -> String {
    text.replace('&', "&&")
}

/// The entries of the submenu on the screen, and what they show.
struct UpdateMenu {
    items: Vec<MenuItem<Wry>>,
    shown: Mutex<MenuView>,
}

/// Shows the state of the update as it is now. Not from the main thread: the changes wait for it.
pub fn refresh(app: &AppHandle) {
    let (Some(menu), Some(updater)) = (app.try_state::<UpdateMenu>(), update::of(app)) else { return };
    // Held over the changes, and the state is read inside: of two calls, the later state stays. The main thread never takes it.
    let mut shown = menu.shown.lock().unwrap_or_else(|e| e.into_inner());
    let view = update_view::menu(&updater.snapshot());
    for (item, ((_, old), (_, new))) in menu.items.iter().zip(update_entries(&shown).into_iter().zip(update_entries(&view))) {
        if old == new {
            continue;
        }
        if let Err(e) = item.set_text(menu_text(&new.text)).and_then(|()| item.set_enabled(new.enabled)) {
            log::line(&format!("menu の更新の項目を変えられない: {e}"));
        }
    }
    *shown = view;
}

/// Puts the menu bar item up. A failure is logged only: the center keeps running without it.
pub fn setup(app: &AppHandle) {
    if let Err(e) = build(app) {
        log::line(&format!("menu bar の項目を作れない: {e}"));
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    if let Some(updater) = update::of(app) {
        let view = update_view::menu(&updater.snapshot());
        let submenu = Submenu::new(app, UPDATE_LABEL, true)?;
        let mut items = Vec::new();
        for (id, entry) in update_entries(&view) {
            let item = MenuItem::with_id(app, id, menu_text(&entry.text), entry.enabled, None::<&str>)?;
            submenu.append(&item)?;
            items.push(item);
        }
        menu.append(&submenu)?;
        app.manage(UpdateMenu { items, shown: Mutex::new(view) });
    }
    for &(id, label) in items_for(service::managing()) {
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
    fn menu_has_stop_and_settings_after_the_submenu() {
        let ids: Vec<&str> = ITEMS.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, [ID_STOP, ID_SETTINGS]);
        assert_eq!(ITEMS[0].1, "止める");
        assert_eq!(ITEMS[1].1, "設定");
    }

    #[test]
    fn system_menu_separates_service_control_from_gui_exit() {
        assert_eq!(items_for(false), ITEMS.as_slice());
        let items = items_for(true);
        assert_eq!(items.len(), 6);
        assert!(items.iter().all(|(id, _)| action_of(id).is_some()));
        assert!(items.iter().any(|(id, _)| action_of(id) == Some(Action::Stop)));
        assert!(items.iter().any(|(id, _)| action_of(id) == Some(Action::Quit)));
        assert!(!items.iter().any(|(id, _)| matches!(action_of(id), Some(Action::Update | Action::UpdateCheck))));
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
    fn the_submenu_has_two_entries_to_press() {
        let view = update_view::menu(&update_view::tests::idle());
        let entries = update_entries(&view);
        let actions: Vec<_> = entries.iter().map(|(id, _)| action_of(id)).collect();
        assert_eq!(actions, [None, None, Some(Action::UpdateCheck), Some(Action::Update), None]);
        // an entry without an action is never enabled
        assert!(entries.iter().all(|(id, e)| action_of(id).is_some() || !e.enabled));
        let texts: Vec<_> = entries.iter().map(|(_, e)| e.text.as_str()).collect();
        assert_eq!(texts, ["現在の版: 0.1.80", "最新: 未確認", "更新を確認", "更新…", "最後の更新: 無し"]);
        assert_eq!(menu_text("a & b"), "a && b");
    }

    #[test]
    fn stop_ends_normally_so_launchd_does_not_restart() {
        // KeepAlive is `SuccessfulExit: false`: only a non-zero end is restarted.
        assert_eq!(STOP_EXIT_CODE, 0);
        assert_eq!(STOP_EXIT_CODE, center::exit_code_after_center(true));
    }
}
