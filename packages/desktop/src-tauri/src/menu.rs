use tauri::menu::{AboutMetadataBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{App, Emitter, EventTarget, Manager};

/// Pick the WebviewWindow that currently has keyboard focus, if any. Tauri
/// 2.11 only exposes a direct `get_focused_window` on the `Manager` trait
/// behind the `unstable` feature flag; we don't want to enable that for one
/// helper, so we walk every managed webview and ask each one whether it's
/// focused.
fn focused_webview_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
}

/// The entries of the app menu that look for a new version, in order: (id, label).
const UPDATE_ITEMS: [(&str, &str); 2] = [
    ("check_for_updates", "アップデートを確認..."),
    ("update_center", "center を更新..."),
];

/// The event of a menu entry that the focused window handles (None: not such an entry).
fn window_event(id: &str) -> Option<&'static str> {
    match id {
        "check_for_updates" => Some("menu:check-for-updates"),
        "update_center" => Some("menu:open-center-update"),
        "settings" => Some("menu:open-settings"),
        "new_task" => Some("menu:open-create-task"),
        _ => None,
    }
}

pub fn setup(app: &mut App) -> tauri::Result<()> {
    // Blank `short_version` so the About panel doesn't show "Version X (X)".
    let about_metadata = AboutMetadataBuilder::new()
        .version(Some(app.package_info().version.to_string()))
        .short_version(Some(String::new()))
        .build();

    let settings_item = MenuItemBuilder::with_id("settings", "Settings...")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;

    let new_task_item = MenuItemBuilder::with_id("new_task", "New Task")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;

    let new_window_item = MenuItemBuilder::with_id("new_window", "New Window")
        .accelerator("CmdOrCtrl+Shift+N")
        .build(app)?;

    let reload_item = MenuItemBuilder::with_id("reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;

    let mut app_menu = SubmenuBuilder::new(app, "bantou").about(Some(about_metadata));
    for (id, label) in UPDATE_ITEMS {
        app_menu = app_menu.item(&MenuItemBuilder::with_id(id, label).build(app)?);
    }
    let app_menu = app_menu
        .separator()
        .item(&settings_item)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&new_task_item)
        .separator()
        .item(&new_window_item)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View").item(&reload_item).build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;

    app.set_menu(menu)?;

    // Events are scoped to the focused window via
    // `emit_to(EventTarget::webview_window(label), …)`; the frontend must
    // listen through `getCurrentWebviewWindow().listen` for the target
    // filter to discriminate.
    app.on_menu_event(|app, event| match event.id().0.as_str() {
        "new_window" => {
            if let Err(e) = crate::workspace::open_new_window_impl(app) {
                eprintln!("failed to open new window from menu: {e}");
            }
        }
        "reload" => {
            if let Some(window) = focused_webview_window(app) {
                if let Err(e) = window.reload() {
                    eprintln!("failed to reload window: {e}");
                }
            }
        }
        id => {
            if let (Some(name), Some(window)) = (window_event(id), focused_webview_window(app)) {
                let target = EventTarget::webview_window(window.label());
                let _ = app.emit_to(target, name, ());
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // The menu itself can only be made on the main thread, which a test does not have: its entries and events are data.
    #[test]
    fn the_center_update_is_below_the_check_for_updates() {
        assert_eq!(UPDATE_ITEMS, [("check_for_updates", "アップデートを確認..."), ("update_center", "center を更新...")]);
    }

    #[test]
    fn the_update_entries_send_the_events_the_screen_listens_to() {
        let screen = include_str!("../../../ui/api/updater.ts");
        for ((id, _), name) in UPDATE_ITEMS.into_iter().zip(["CHECK_FOR_UPDATES_EVENT", "OPEN_CENTER_UPDATE_EVENT"]) {
            let event = window_event(id).unwrap();
            assert!(screen.contains(&format!("export const {name} = \"{event}\";")), "{id}: {event}");
        }
        assert_eq!(window_event("update_center"), Some("menu:open-center-update"));
    }

    #[test]
    fn the_other_entries_keep_their_events() {
        assert_eq!(window_event("settings"), Some("menu:open-settings"));
        assert_eq!(window_event("new_task"), Some("menu:open-create-task"));
        // these two act on the app and the window themselves
        for id in ["new_window", "reload", "other"] {
            assert_eq!(window_event(id), None, "{id}");
        }
    }
}
