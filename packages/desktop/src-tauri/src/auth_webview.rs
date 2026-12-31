//! Authorization pages (Gitea / GitHub / npm) opened in a separate window.
//!
//! The window is incognito, may navigate only to http(s), and is not named by any
//! capability, so the remote page cannot call an app command. Nothing about the URL
//! or the owner is logged: an authorization URL can carry a secret in its query.
//!
//! At most one auth window exists for the whole app. The slot is decided under
//! `AUTH_SLOT` before the window is built. Building and destroying run without the
//! guard: `destroy` can emit `Destroyed` on this same thread, and that handler
//! also locks the slot.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};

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
const OWNER_MAX_LEN: usize = 64;
const IN_USE: &str = "auth window is in use";

static NEXT_LABEL: AtomicU64 = AtomicU64::new(1);

/// App-wide auth window. `label: None` is a reservation held while a window is
/// being replaced or built, so a second `open` cannot create another window.
struct AuthSlot {
    owner: String,
    label: Option<String>,
}

static AUTH_SLOT: Mutex<Option<AuthSlot>> = Mutex::new(None);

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

/// Opaque per-view token. Empty, over 64 chars, or anything but ASCII
/// alphanumeric and `-` is refused. The value itself is never put in an error.
pub(crate) fn accepted_owner(owner: &str) -> Result<(), &'static str> {
    if owner.is_empty() || owner.len() > OWNER_MAX_LEN {
        return Err("owner is invalid");
    }
    if !owner
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("owner is invalid");
    }
    Ok(())
}

/// What `open` may do, given the recorded slot and whether that window is still alive.
/// A missing window (`window_present == false`) is treated as no window, even if a
/// record remains. `reserved` is an in-flight create: it blocks every owner, including
/// the one that reserved it, so two creates cannot overlap.
#[derive(Debug, PartialEq, Eq)]
enum OpenDecision {
    OpenFresh,
    Replace,
    RefuseInUse,
}

fn open_decision(
    recorded_owner: Option<&str>,
    window_present: bool,
    reserved: bool,
    requester: &str,
) -> OpenDecision {
    if reserved {
        return OpenDecision::RefuseInUse;
    }
    if !window_present {
        return OpenDecision::OpenFresh;
    }
    match recorded_owner {
        Some(owner) if owner == requester => OpenDecision::Replace,
        Some(_) => OpenDecision::RefuseInUse,
        None => OpenDecision::OpenFresh,
    }
}

fn is_auth_label(label: &str) -> bool {
    label.starts_with(LABEL_PREFIX) && label.len() > LABEL_PREFIX.len()
}

fn ensure_main(webview: &tauri::WebviewWindow) -> CmdResult<()> {
    if webview.label() == MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err(CommandError::other(
            "auth webview commands are only available to the main window",
        ))
    }
}

fn lock_slot() -> std::sync::MutexGuard<'static, Option<AuthSlot>> {
    AUTH_SLOT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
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

/// Drop a reservation this owner still holds (create failed, or replace could not finish).
fn clear_own_reservation(owner: &str) {
    let mut slot = lock_slot();
    if matches!(slot.as_ref(), Some(current) if current.owner == owner && current.label.is_none())
    {
        *slot = None;
    }
}

fn open_window(app: &tauri::AppHandle, url: Url, owner: String) -> CmdResult<String> {
    let previous = {
        let mut slot = lock_slot();
        let (recorded_owner, window_present, reserved) = match slot.as_ref() {
            Some(current) => {
                let present = current.label.as_deref().is_some_and(|label| {
                    app.get_webview_window(label).is_some()
                });
                (
                    Some(current.owner.clone()),
                    present,
                    current.label.is_none(),
                )
            }
            None => (None, false, false),
        };
        match open_decision(
            recorded_owner.as_deref(),
            window_present,
            reserved,
            &owner,
        ) {
            OpenDecision::RefuseInUse => return Err(CommandError::other(IN_USE)),
            OpenDecision::Replace => {
                let old = slot.as_ref().and_then(|current| current.label.clone());
                *slot = Some(AuthSlot {
                    owner: owner.clone(),
                    label: None,
                });
                old
            }
            OpenDecision::OpenFresh => {
                *slot = Some(AuthSlot {
                    owner: owner.clone(),
                    label: None,
                });
                None
            }
        }
    };

    if let Some(old) = previous {
        if let Some(window) = app.get_webview_window(&old) {
            if let Err(err) = window.destroy() {
                // The old window is still there. Put the record back and do not open another.
                let mut slot = lock_slot();
                if matches!(slot.as_ref(), Some(current) if current.owner == owner && current.label.is_none())
                {
                    *slot = Some(AuthSlot {
                        owner,
                        label: Some(old),
                    });
                }
                return Err(CommandError::other(err));
            }
        }
    }

    let label = format!("{LABEL_PREFIX}{}", NEXT_LABEL.fetch_add(1, Ordering::Relaxed));
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(WINDOW_TITLE)
        .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
        .incognito(true)
        .on_navigation(navigation_allowed)
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
        .build();
    if let Err(err) = built {
        clear_own_reservation(&owner);
        return Err(CommandError::other(err));
    }

    let mut slot = lock_slot();
    if matches!(slot.as_ref(), Some(current) if current.owner == owner && current.label.is_none())
    {
        if let Some(current) = slot.as_mut() {
            current.label = Some(label.clone());
        }
        return Ok(label);
    }
    drop(slot);
    // The reservation is no longer ours. Do not leave an untracked window behind.
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.destroy();
    }
    Err(CommandError::other(IN_USE))
}

#[tauri::command]
pub fn auth_webview_open(
    app: tauri::AppHandle,
    webview: tauri::WebviewWindow,
    url: String,
    owner: String,
) -> CmdResult<String> {
    ensure_main(&webview)?;
    let url = accepted_auth_url(&url).map_err(CommandError::other)?;
    accepted_owner(&owner).map_err(CommandError::other)?;
    on_main(&app, move |app| open_window(app, url, owner))?
}

#[tauri::command]
pub fn auth_webview_close(
    app: tauri::AppHandle,
    webview: tauri::WebviewWindow,
    label: String,
) -> CmdResult<()> {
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
/// Clears the slot only when the destroyed label is the live one, not a reservation
/// held for a replacement that is still being built.
pub(crate) fn on_window_destroyed(window: &tauri::Window) {
    let label = window.label();
    if !is_auth_label(label) {
        return;
    }
    {
        let mut slot = lock_slot();
        if slot.as_ref().and_then(|current| current.label.as_deref()) == Some(label) {
            *slot = None;
        }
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
    fn owner_accepts_ascii_alnum_and_hyphen_up_to_64() {
        assert!(accepted_owner("view-1").is_ok());
        assert!(accepted_owner("A").is_ok());
        assert!(accepted_owner(&"a".repeat(64)).is_ok());
        assert!(accepted_owner("abcXYZ-09").is_ok());
    }

    #[test]
    fn owner_refuses_empty_long_and_non_ascii_token_chars() {
        assert!(accepted_owner("").is_err());
        assert!(accepted_owner(&"a".repeat(65)).is_err());
        for raw in [" ", "view_1", "view.1", "view/1", "所有者", "a b", "a\nb"] {
            let err = accepted_owner(raw).unwrap_err();
            assert_eq!(err, "owner is invalid");
            // The message must not echo the token. A single space is already in the message.
            if raw.trim().len() > 1 {
                assert!(!err.contains(raw), "{raw}");
            }
        }
    }

    #[test]
    fn open_decision_is_fresh_same_or_other() {
        assert_eq!(
            open_decision(None, false, false, "a"),
            OpenDecision::OpenFresh
        );
        assert_eq!(
            open_decision(Some("a"), false, false, "a"),
            OpenDecision::OpenFresh,
            "a record whose window is gone is absent"
        );
        assert_eq!(
            open_decision(Some("b"), false, false, "a"),
            OpenDecision::OpenFresh
        );
        assert_eq!(
            open_decision(Some("a"), true, false, "a"),
            OpenDecision::Replace
        );
        assert_eq!(
            open_decision(Some("b"), true, false, "a"),
            OpenDecision::RefuseInUse
        );
        assert_eq!(
            open_decision(Some("a"), false, true, "a"),
            OpenDecision::RefuseInUse,
            "an in-flight reservation blocks even the same owner"
        );
        assert_eq!(
            open_decision(Some("a"), false, true, "b"),
            OpenDecision::RefuseInUse
        );
    }

    #[test]
    fn in_use_error_names_neither_url_nor_owner() {
        assert_eq!(IN_USE, "auth window is in use");
        assert!(!IN_USE.contains("http"));
        assert!(!IN_USE.contains("owner"));
    }

    #[test]
    fn navigation_refuses_the_same_urls_the_opener_refuses() {
        assert!(navigation_allowed(
            &Url::parse("https://github.com/login").unwrap()
        ));
        assert!(!navigation_allowed(&Url::parse("file:///tmp/x").unwrap()));
        assert!(!navigation_allowed(
            &Url::parse("javascript:alert(1)").unwrap()
        ));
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
