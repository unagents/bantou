//! The client key of a center (docs/design/center-graphql-server.md 2.4, decision 7).
//!
//! A center running as a server (bantou-center, form (b)) hands a key to a client on its first connection
//! (`POST /auth/key`), looking only at whether the client's IP is inside the ranges set on the server side. Every other
//! request must carry the key (`Authorization: Bearer <key>`). The desktop asks once and remembers the key here: in
//! the settings store (`settings.json` of the app data dir) under `CENTER_KEYS`, one per center (`host:port`), as plain
//! text like the own center's token next to it. No command returns the key and the settings the dialog reads
//! (`center`) do not hold it; it is not kept away from the webview by more than that (the store plugin's file is the
//! same one).
//!
//! Used for a `server` target (the IP entered in the settings) and for a center on this Mac that this app did not
//! start (`center::attached`), when that one refuses our token.

use crate::center_mcp::{Target, TargetSource};
use crate::workspace::SETTINGS_FILE;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri_plugin_store::StoreExt;

const CENTER_KEYS: &str = "centerKeys";
/// A refused or failed request for a key is not repeated sooner than this (the screens ask for the connection state often).
const RETRY_AFTER: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// The last failed attempt per center: when, and what to show meanwhile.
static LAST_FAILURE: Mutex<Option<HashMap<String, (Instant, String)>>> = Mutex::new(None);
/// One request for a key at a time per center: requests in flight together would each make the center issue a key.
static IN_FLIGHT: Mutex<Option<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> = Mutex::new(None);

fn gate(id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    IN_FLIGHT.lock().unwrap().get_or_insert_with(HashMap::new).entry(id.to_string()).or_default().clone()
}

/// Drop the remembered refusals: the next `recover` asks at once (a settings save).
pub(crate) fn forget_failures() {
    *LAST_FAILURE.lock().unwrap() = None;
}

/// Whether a refusal `since` ago still holds back a new request (`force`: the user asked, never held back).
pub(crate) fn held_back(since: Duration, force: bool) -> bool {
    !force && since < RETRY_AFTER
}

/// `host:port` of the center `url` points at: the name its key is kept under.
pub(crate) fn key_id(url: &str) -> Option<String> {
    let u = reqwest::Url::parse(url).ok()?;
    Some(format!("{}:{}", u.host_str()?, u.port_or_known_default()?))
}

/// Whether `t` is a center that takes a key (see the module doc).
pub(crate) fn applies(t: &Target, attached: bool) -> bool {
    match t.source {
        TargetSource::Server => true,
        TargetSource::Sidecar => attached,
        TargetSource::Remote => false,
    }
}

fn load(app: &tauri::AppHandle, id: &str) -> Option<String> {
    let store = app.store(SETTINGS_FILE).ok()?;
    store.get(CENTER_KEYS)?.get(id)?.as_str().map(str::to_string).filter(|k| !k.is_empty())
}

fn save(app: &tauri::AppHandle, id: &str, key: &str) -> Result<(), String> {
    let store = app.store(SETTINGS_FILE).map_err(|e| e.to_string())?;
    let mut keys = match store.get(CENTER_KEYS) {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    keys.insert(id.to_string(), Value::String(key.to_string()));
    store.set(CENTER_KEYS, Value::Object(keys));
    store.save().map_err(|e| e.to_string())
}

/// Put the remembered key on `t`. A server target has no other credential; an attached center keeps our token until a key was needed.
pub(crate) fn apply(app: &tauri::AppHandle, t: &mut Target) {
    if !applies(t, crate::center::attached()) {
        return;
    }
    if let Some(k) = key_id(&t.url).and_then(|id| load(app, &id)) {
        t.token = Some(k);
    }
}

/// What the center's answer to the request for a key means. Ok: the key.
pub(crate) fn read_answer(status: u16, body: &str) -> Result<String, String> {
    match status {
        200 => serde_json::from_str::<Value>(body)
            .ok()
            .and_then(|v| v["key"].as_str().map(str::to_string))
            .filter(|k| !k.is_empty())
            .ok_or_else(|| "center の応答に鍵が無い".to_string()),
        403 => Err("center が鍵を渡さない: この PC の IP が、center 側の「鍵を渡す IP の範囲」（設定の keyRanges）に入っていない。center の host の menu bar「設定の file を開く」で keyRanges に足し、center を起動し直す".to_string()),
        404 | 405 => Err(format!("この center は鍵を渡す接続を持たない (HTTP {status})。center の版を確かめる")),
        s => Err(format!("鍵を取れない (HTTP {s})")),
    }
}

/// Whether the center refuses the credential `t` carries now (HTTP 401 on a GraphQL request).
async fn refused(client: &reqwest::Client, t: &Target) -> bool {
    let Ok(url) = crate::terminal::center_url(&t.url, &["graphql"]) else { return false };
    let mut req = client.post(url).header("content-type", "application/json").body(r#"{"query":"{ __typename }"}"#).timeout(REQUEST_TIMEOUT);
    if let Some(token) = t.token.as_deref() {
        req = req.bearer_auth(token);
    }
    matches!(req.send().await, Ok(r) if r.status().as_u16() == 401)
}

/// `POST <center>/auth/key`: the first connection (no credential, no body) or, with `kind`, a key of that kind asked with the credential `t` carries.
async fn post_key(client: &reqwest::Client, t: &Target, kind: Option<&str>) -> Result<(u16, String), String> {
    let url = crate::terminal::center_url(&t.url, &["auth", "key"])?;
    let mut req = client.post(url).timeout(REQUEST_TIMEOUT);
    if let Some(kind) = kind {
        req = req.header("content-type", "application/json").body(json!({ "kind": kind }).to_string());
        if let Some(token) = t.token.as_deref() {
            req = req.bearer_auth(token);
        }
    }
    let res = req.send().await.map_err(|e| format!("鍵を取る接続に失敗: {}", e.without_url()))?;
    let status = res.status().as_u16();
    Ok((status, res.text().await.unwrap_or_default()))
}

async fn request(client: &reqwest::Client, t: &Target) -> Result<String, String> {
    let (status, body) = post_key(client, t, None).await?;
    read_answer(status, &body)
}

/// What the center's answer to a request for a key of the `mcp` kind means (design 8.1 #11, 8.2). Ok: the key.
pub(crate) fn read_mcp_answer(status: u16, body: &str) -> Result<String, String> {
    match status {
        401 | 403 => Err(format!("center が MCP 用の鍵を渡さない (HTTP {status}): この PC の鍵では頼めない")),
        200 => {
            // An old center ignores the body and answers a key of no kind (read later as `desktop`, which can resolve): never use it.
            let kind = serde_json::from_str::<Value>(body).ok().and_then(|v| v["kind"].as_str().map(str::to_string));
            if kind.as_deref() != Some("mcp") {
                return Err("center の版が古い: MCP 用の鍵（kind: mcp）として出した鍵か確かめられない。center を新しい版にしてから、もう一度作る".to_string());
            }
            read_answer(200, body)
        }
        s => read_answer(s, body),
    }
}

/// Ask the center `t` points at for a key of the `mcp` kind (it cannot resolve an approval), as a `desktop` kind caller.
/// Keys are not revoked: call this only when the user asks. Nothing is stored.
pub(crate) async fn mint_mcp(client: &reqwest::Client, t: &Target) -> Result<String, String> {
    let (status, body) = post_key(client, t, Some("mcp")).await?;
    read_mcp_answer(status, &body)
}

/// Ask the center for a key when it refuses what `t` carries, and remember it. Ok(true): a new key is stored (read the
/// target again). Ok(false): nothing to do (not a center that takes keys, or it does not refuse us). Err: why there is no key.
/// `force`: ask even when the center refused a moment ago.
pub(crate) async fn recover(app: &tauri::AppHandle, client: &reqwest::Client, t: &Target, force: bool) -> Result<bool, String> {
    if !applies(t, crate::center::attached()) {
        return Ok(false);
    }
    let Some(id) = key_id(&t.url) else { return Ok(false) };
    let gate = gate(&id);
    let _one = gate.lock().await;
    // Another request got a key while this one waited: use that one.
    if let Some(k) = load(app, &id) {
        if t.token.as_deref() != Some(k.as_str()) {
            return Ok(true);
        }
    }
    if let Some((at, message)) = LAST_FAILURE.lock().unwrap().get_or_insert_with(HashMap::new).get(&id) {
        if held_back(at.elapsed(), force) {
            return Err(message.clone());
        }
    }
    if !refused(client, t).await {
        return Ok(false);
    }
    let got = match request(client, t).await {
        Ok(key) => save(app, &id, &key),
        Err(e) => Err(e),
    };
    let mut failures = LAST_FAILURE.lock().unwrap();
    let failures = failures.get_or_insert_with(HashMap::new);
    match got {
        Ok(()) => {
            failures.remove(&id);
            log::info!("center {id} から鍵を受け取った");
            Ok(true)
        }
        Err(e) => {
            log::warn!("center {id} の鍵: {e}");
            failures.insert(id, (Instant::now(), e.clone()));
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(url: &str, source: TargetSource) -> Target {
        Target { url: url.to_string(), token: None, source }
    }

    #[test]
    fn a_key_is_kept_per_host_and_port() {
        assert_eq!(key_id("http://192.168.1.200:7910/mcp").as_deref(), Some("192.168.1.200:7910"));
        assert_eq!(key_id("http://127.0.0.1:8000/mcp").as_deref(), Some("127.0.0.1:8000"));
        assert_eq!(key_id("http://[::1]:7910/mcp").as_deref(), Some("[::1]:7910"));
        assert_eq!(key_id("not a url"), None);
    }

    #[test]
    fn only_a_server_and_an_attached_center_take_a_key() {
        assert!(applies(&target("http://10.0.0.1:7910/mcp", TargetSource::Server), false));
        assert!(applies(&target("http://127.0.0.1:7910/mcp", TargetSource::Sidecar), true));
        // our own center gets our token, an old pasted remote its pasted token
        assert!(!applies(&target("http://127.0.0.1:7910/mcp", TargetSource::Sidecar), false));
        assert!(!applies(&target("http://10.0.0.1:7910/mcp", TargetSource::Remote), true));
    }

    #[test]
    fn a_refusal_holds_back_the_next_request_unless_the_user_asked() {
        assert!(held_back(Duration::from_secs(1), false));
        assert!(!held_back(RETRY_AFTER, false));
        assert!(!held_back(Duration::from_secs(1), true));
    }

    #[test]
    fn requests_for_one_center_share_a_gate() {
        assert!(std::sync::Arc::ptr_eq(&gate("10.0.0.1:7910"), &gate("10.0.0.1:7910")));
        assert!(!std::sync::Arc::ptr_eq(&gate("10.0.0.1:7910"), &gate("10.0.0.2:7910")));
    }

    #[test]
    fn the_answer_is_a_key_or_a_reason() {
        assert_eq!(read_answer(200, r#"{"key":"abc"}"#).as_deref(), Ok("abc"));
        assert!(read_answer(200, "{}").is_err());
        assert!(read_answer(200, "<html>").is_err());
        assert!(read_answer(403, r#"{"error":"forbidden"}"#).unwrap_err().contains("keyRanges"));
        assert!(read_answer(404, "").unwrap_err().contains("404"));
        assert!(read_answer(500, "").unwrap_err().contains("500"));
    }

    #[test]
    fn a_refused_mcp_key_is_not_a_keyranges_problem() {
        assert_eq!(read_mcp_answer(200, r#"{"key":"abc","kind":"mcp"}"#).as_deref(), Ok("abc"));
        for s in [401, 403] {
            let e = read_mcp_answer(s, "").unwrap_err();
            assert!(e.contains(&s.to_string()) && !e.contains("keyRanges"), "{e}");
        }
        assert!(read_mcp_answer(500, "").unwrap_err().contains("500"));
    }

    #[test]
    fn a_key_not_marked_mcp_is_never_taken_as_one() {
        // an old center answers `{ key }` without a kind; a `desktop` kind or an unreadable answer is no better
        for body in [r#"{"key":"abc"}"#, r#"{"key":"abc","kind":"desktop"}"#, r#"{"key":"abc","kind":null}"#, r#"{"key":"abc","kind":"MCP"}"#] {
            let e = read_mcp_answer(200, body).unwrap_err();
            assert!(e.contains("版が古い") && !e.contains("abc"), "{e}");
        }
        assert!(read_mcp_answer(200, "<html>").unwrap_err().contains("版が古い"));
        // the first-connection answer keeps its meaning (the desktop's own key)
        assert_eq!(read_answer(200, r#"{"key":"abc","kind":"desktop"}"#).as_deref(), Ok("abc"));
    }
}
