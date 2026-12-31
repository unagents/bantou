//! Authorization pages (Gitea / GitHub / npm) opened in a separate window.
//!
//! The window is incognito, may navigate only to http(s), and is not named by any
//! capability, so the remote page cannot call an app command. Nothing about the URL
//! is logged: an authorization URL can carry a secret in its query.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;

use tauri::{
    webview::NewWindowResponse, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};

use crate::error::{CmdResult, CommandError};
use crate::workspace::MAIN_WINDOW_LABEL;

/// Payload of `auth-webview-closed`. Label only — never the URL.
pub(crate) const CLOSED_EVENT: &str = "auth-webview-closed";

const LABEL_PREFIX: &str = "auth-webview-";
const WINDOW_TITLE: &str = "認可";
const WINDOW_WIDTH: f64 = 900.0;
const WINDOW_HEIGHT: f64 = 720.0;

static NEXT_LABEL: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, serde::Serialize)]
struct ClosedPayload {
    label: String,
}

/// `http` / `https` only, with a host and no userinfo. Anything else is refused.
pub(crate) fn accepted_auth_url(raw: &str) -> Result<Url, &'static str> {
    let url = Url::parse(raw).map_err(|_| "url is not a valid URL")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("url scheme must be http or https");
    }
    if url.host().is_none() {
        return Err("url must have a host");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("url must not contain userinfo");
    }
    Ok(url)
}

fn is_auth_label(label: &str) -> bool {
    label.starts_with(LABEL_PREFIX) && label.len() > LABEL_PREFIX.len()
}

fn ensure_main(webview: &tauri::WebviewWindow) -> CmdResult<()> {
    if webview.label() == MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err(CommandError::other("auth webview commands are only available to the main window"))
    }
}

/// Run `f` on the main thread and wait. wry runs the closure inline when already there
/// (`send_user_message`), so this does not deadlock a command that is already on main.
fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&tauri::AppHandle) -> T + Send + 'static,
) -> CmdResult<T> {
    let (tx, rx) = mpsc::channel();
    let app_for_task = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&app_for_task));
    })
    .map_err(CommandError::other)?;
    rx.recv()
        .map_err(|_| CommandError::other("main thread dropped the auth window task"))
}

fn navigation_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

fn open_window(app: &tauri::AppHandle, url: Url) -> CmdResult<String> {
    let n = NEXT_LABEL.fetch_add(1, Ordering::Relaxed);
    let label = format!("{LABEL_PREFIX}{n}");
    WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(WINDOW_TITLE)
        .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
        .incognito(true)
        .on_navigation(navigation_allowed)
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
        .build()
        .map_err(CommandError::other)?;
    Ok(label)
}

#[tauri::command]
pub fn auth_webview_open(app: tauri::AppHandle, webview: tauri::WebviewWindow, url: String) -> CmdResult<String> {
    ensure_main(&webview)?;
    let url = accepted_auth_url(&url).map_err(CommandError::other)?;
    on_main(&app, move |app| open_window(app, url))?
}

#[tauri::command]
pub fn auth_webview_close(app: tauri::AppHandle, webview: tauri::WebviewWindow, label: String) -> CmdResult<()> {
    ensure_main(&webview)?;
    if !is_auth_label(&label) {
        return Err(CommandError::other("label is not an auth webview"));
    }
    on_main(&app, move |app| {
        if let Some(window) = app.get_webview_window(&label) {
            // `destroy` cannot be cancelled by `prevent_close`, and still emits `Destroyed`.
            // A window that could not be destroyed is still there: the caller must not take it as closed.
            window.destroy().map_err(CommandError::other)?;
        }
        // No window with this label: already closed, which is not a failure.
        Ok(())
    })?
}

/// Called from `lib.rs` on `WindowEvent::Destroyed`, after the existing cleanup.
/// One emit for both a user close and `auth_webview_close`.
pub(crate) fn on_window_destroyed(window: &tauri::Window) {
    let label = window.label();
    if !is_auth_label(label) {
        return;
    }
    let _ = window.emit_to(
        MAIN_WINDOW_LABEL,
        CLOSED_EVENT,
        ClosedPayload {
            label: label.to_string(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_and_https_with_a_host_are_accepted() {
        for raw in [
            "https://github.com/login/oauth/authorize",
            "http://127.0.0.1:3000/login/oauth/authorize",
            "https://gitea.example/login/oauth/authorize?state=1&code=2#f",
            "HTTP://Example.COM/path",
            "https://[::1]/cb",
        ] {
            let url = accepted_auth_url(raw).unwrap_or_else(|e| panic!("{raw}: {e}"));
            assert!(matches!(url.scheme(), "http" | "https"), "{raw}");
        }
    }

    #[test]
    fn other_schemes_userinfo_and_unparseable_urls_are_refused() {
        for raw in [
            "",
            "not a url",
            "/relative",
            "javascript:alert(1)",
            "data:text/html,hi",
            "file:///etc/passwd",
            "tauri://localhost",
            "about:blank",
            "ftp://example.com/",
            "http://user@example.com/",
            "https://user:secret@example.com/cb",
            "https://:secret@example.com/",
            "http://",
            "https://",
        ] {
            assert!(accepted_auth_url(raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn navigation_refuses_the_same_urls_the_opener_refuses() {
        assert!(navigation_allowed(&Url::parse("https://github.com/login").unwrap()));
        assert!(!navigation_allowed(&Url::parse("file:///tmp/x").unwrap()));
        assert!(!navigation_allowed(&Url::parse("javascript:alert(1)").unwrap()));
        assert!(!navigation_allowed(
            &Url::parse("https://user:secret@example.com/").unwrap()
        ));
    }

    #[test]
    fn only_a_label_with_a_suffix_is_an_auth_window() {
        assert!(is_auth_label("auth-webview-1"));
        assert!(is_auth_label("auth-webview-12"));
        assert!(!is_auth_label("auth-webview-"));
        assert!(!is_auth_label("main"));
        assert!(!is_auth_label("auth-webview"));
        assert!(!is_auth_label("xauth-webview-1"));
    }

    /// App commands stay unreachable from the external page while this holds:
    /// `capabilities/default.json` names only `main` and has no `remote` entry.
    /// tauri 2.11.2 `webview/mod.rs` rejects an invoke when the origin is remote and
    /// `resolve_access` returns none (no capability matched the window and the URL).
    #[test]
    fn the_default_capability_does_not_name_the_auth_window() {
        let text = include_str!("../capabilities/default.json");
        let caps: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(caps["windows"], serde_json::json!(["main"]));
        assert!(caps.get("remote").is_none());
        assert!(!text.contains("auth-webview"));
    }
}
