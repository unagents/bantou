//! The client key of a center (docs/design/center-graphql-server.md 2.4, decision 7).
//!
//! A center running as a server (bantou-center, form (b)) hands a key to a client on its first connection
//! (`POST /auth/key`), looking only at whether the client's IP is inside the ranges set on the server side. Every other
//! request must carry the key (`Authorization: Bearer <key>`). The desktop asks once and remembers the key here: in
//! the settings store (`settings.json` of the app data dir) under `CENTER_KEYS`, as plain text like the own center's
//! token next to it. Where in `CENTER_KEYS` (`slot`):
//! - the `server` of the settings (the center on another host, named by IP and port): under `SERVER_SLOT`, one key for
//!   that one setting whatever IP / port it names now. The user takes the key once from an IP inside the center's ranges
//!   (the LAN) and then changes the IP to one outside them (a Tailscale address) to the same center: the key must follow.
//!   The desktop cannot tell two centers apart before it is let in, so the setting is the center: when the IP is changed
//!   to another center, that one refuses the key (401) and a new key is asked for, which only works from inside its
//!   ranges, and replaces the stored one.
//! - a center on this Mac that this app did not start (attached): under its `host:port`, as before.
//!
//! Keys stored per `host:port` by earlier versions for a `server` are taken over into `SERVER_SLOT` (`pick`).
//! No command returns the key and the settings the dialog reads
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
/// Where the key of the `server` of the settings is kept (not a `host:port`: it has no ':').
const SERVER_SLOT: &str = "server";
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

/// The refusal that still holds back a request for the key of center `id`: what to show meanwhile.
fn held_back_now(id: &str, force: bool) -> Option<String> {
    let failures = LAST_FAILURE.lock().unwrap();
    let (at, message) = failures.as_ref()?.get(id)?;
    held_back(at.elapsed(), force).then(|| message.clone())
}

fn remember_failure(id: &str, message: &str) {
    LAST_FAILURE.lock().unwrap().get_or_insert_with(HashMap::new).insert(id.to_string(), (Instant::now(), message.to_string()));
}

fn forget_failure(id: &str) {
    if let Some(failures) = LAST_FAILURE.lock().unwrap().as_mut() {
        failures.remove(id);
    }
}

/// The order of a request for the key of center `id` (`recover`, without the store and the network):
/// - `newer_key`: a key other than the one the caller carries is stored (another request got it) → Ok(true).
/// - A refusal a moment ago → its reason, at once and **without the gate**: while there is no key every request of the
///   screens comes here, and none of them waits behind the one that is asking the center (up to `REQUEST_TIMEOUT`).
/// - Else through the gate, one at a time, and both are looked at again (the one before us may have got a key, or been
///   refused): only one that still has to ask runs `ask` (Ok(true): a key was stored, Ok(false): the center does not refuse us).
async fn one_at_a_time<F, Fut>(id: &str, force: bool, newer_key: impl Fn() -> bool, ask: F) -> Result<bool, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<bool, String>>,
{
    if newer_key() {
        return Ok(true);
    }
    if let Some(message) = held_back_now(id, force) {
        return Err(message);
    }
    let gate = gate(id);
    let _one = gate.lock().await;
    // Another request got a key, or was refused, while this one waited: use that.
    if newer_key() {
        return Ok(true);
    }
    if let Some(message) = held_back_now(id, force) {
        return Err(message);
    }
    match ask().await {
        Ok(got) => {
            if got {
                forget_failure(id);
            }
            Ok(got)
        }
        Err(e) => {
            remember_failure(id, &e);
            Err(e)
        }
    }
}

/// `host:port` of the center `url` points at: the name its key is kept under.
pub(crate) fn key_id(url: &str) -> Option<String> {
    let u = reqwest::Url::parse(url).ok()?;
    Some(format!("{}:{}", u.host_str()?, u.port_or_known_default()?))
}

/// Whether `t` is a center that takes a key (see the module doc).
pub(crate) fn applies(t: &Target, attached: bool) -> bool {
    if t.user_token {
        return false;
    }
    match t.source {
        TargetSource::Server => true,
        TargetSource::Sidecar => attached,
        TargetSource::Remote => false,
    }
}

/// Where in `CENTER_KEYS` the key of `t` is kept (see the module doc). None: `t` has no place (an unreadable URL).
pub(crate) fn slot(t: &Target) -> Option<String> {
    match t.source {
        TargetSource::Server => Some(SERVER_SLOT.to_string()),
        _ => key_id(&t.url),
    }
}

fn key_of(keys: &serde_json::Map<String, Value>, id: &str) -> Option<String> {
    keys.get(id)?.as_str().map(str::to_string).filter(|k| !k.is_empty())
}

/// Whether `id` (`host:port`) names this Mac: a loopback IP or the name `localhost`.
fn loopback(id: &str) -> bool {
    let host = id.rsplit_once(':').map_or(id, |(h, _)| h).trim_start_matches('[').trim_end_matches(']');
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// The key of `t` in the stored `keys` (without the store), and whether it was found where an earlier version put it
/// (then the caller copies it into `SERVER_SLOT`). For a `server` with nothing in `SERVER_SLOT`:
/// - the key earlier versions kept under the `host:port` it names now;
/// - else, when earlier versions kept exactly one key for a center on another host (not a loopback `host:port`, which
///   is an attached center's), that one: the IP was changed (LAN → Tailscale) before this version took the key over.
pub(crate) fn pick(keys: &serde_json::Map<String, Value>, t: &Target) -> Option<(String, bool)> {
    let id = slot(t)?;
    if let Some(k) = key_of(keys, &id) {
        return Some((k, false));
    }
    if t.source != TargetSource::Server {
        return None;
    }
    if let Some(k) = key_id(&t.url).and_then(|legacy| key_of(keys, &legacy)) {
        return Some((k, true));
    }
    let mut others = keys.iter().filter(|(id, _)| id.as_str() != SERVER_SLOT && !loopback(id)).filter_map(|(id, _)| key_of(keys, id));
    match (others.next(), others.next()) {
        (Some(k), None) => Some((k, true)),
        _ => None,
    }
}

fn stored_keys(app: &tauri::AppHandle) -> serde_json::Map<String, Value> {
    match app.store(SETTINGS_FILE).ok().and_then(|s| s.get(CENTER_KEYS)) {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    }
}

/// Put `key` (a key the center of `t` handed out) where the key of `t` is kept (`slot`). false: `t` has no place.
pub(crate) fn put(keys: &mut serde_json::Map<String, Value>, t: &Target, key: &str) -> bool {
    let Some(place) = slot(t) else { return false };
    keys.insert(place, Value::String(key.to_string()));
    true
}

/// Copy `key`, found where an earlier version kept it (`pick`), into `SERVER_SLOT`, only while that is still empty:
/// `recover` may have stored a newer key there since `pick` looked. false: nothing copied.
pub(crate) fn take_over(keys: &mut serde_json::Map<String, Value>, key: &str) -> bool {
    if key_of(keys, SERVER_SLOT).is_some() {
        return false;
    }
    keys.insert(SERVER_SLOT.to_string(), Value::String(key.to_string()));
    true
}

/// The stored key of `t`; one an earlier version kept is copied into `SERVER_SLOT` (kept where it was too).
fn load(app: &tauri::AppHandle, t: &Target) -> Option<String> {
    let (key, taken_over) = pick(&stored_keys(app), t)?;
    if taken_over {
        match save(app, |keys| take_over(keys, &key)) {
            Ok(true) => log::info!("server の center の鍵を、IP と port の組の保存から引き継いだ"),
            Ok(false) => {}
            Err(e) => log::warn!("server の center の鍵を引き継げない: {e}"),
        }
    }
    Some(key)
}

/// Change the stored keys with `change`, read from the store just before; saved only when `change` returns true.
fn save(app: &tauri::AppHandle, change: impl FnOnce(&mut serde_json::Map<String, Value>) -> bool) -> Result<bool, String> {
    let store = app.store(SETTINGS_FILE).map_err(|e| e.to_string())?;
    let mut keys = match store.get(CENTER_KEYS) {
        Some(Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    if !change(&mut keys) {
        return Ok(false);
    }
    store.set(CENTER_KEYS, Value::Object(keys));
    store.save().map_err(|e| e.to_string())?;
    Ok(true)
}

/// Put the remembered key on `t`. A server target has no other credential; an attached center keeps our token until a key was needed.
pub(crate) fn apply(app: &tauri::AppHandle, t: &mut Target) {
    if !applies(t, crate::center::attached()) {
        return;
    }
    if let Some(k) = load(app, t) {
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
        403 => Err("center が鍵を渡さない: この PC はこの center が受け取る鍵を持たず、今の IP では center 側の「鍵を渡す IP の範囲」（設定の keyRanges）の外から来ている。範囲の内の IP（例: 同じ LAN の IP）を入れて一度つなぎ、鍵を受け取る。受け取った後は IP を替えても（例: Tailscale の IP）同じ center ならその鍵で入れる。または center の host の menu bar「設定の file を開く」で keyRanges に足し、center を起動し直す".to_string()),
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
    // The gate and the refusals go by the center asked (`host:port`); the key is kept in the target's `slot` (`put`).
    let (Some(id), Some(_)) = (key_id(&t.url), slot(t)) else { return Ok(false) };
    let newer_key = || load(app, t).is_some_and(|k| t.token.as_deref() != Some(k.as_str()));
    one_at_a_time(&id, force, newer_key, || async {
        if !refused(client, t).await {
            return Ok(false);
        }
        let got = match request(client, t).await {
            Ok(key) => save(app, |keys| put(keys, t, &key)).map(|_| ()),
            Err(e) => Err(e),
        };
        match got {
            Ok(()) => {
                log::info!("center {id} から鍵を受け取った");
                Ok(true)
            }
            Err(e) => {
                log::warn!("center {id} の鍵: {e}");
                Err(e)
            }
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(url: &str, source: TargetSource) -> Target {
        Target { url: url.to_string(), token: None, source, user_token: false }
    }

    #[test]
    fn a_key_is_kept_per_host_and_port() {
        assert_eq!(key_id("http://192.168.1.200:7910/mcp").as_deref(), Some("192.168.1.200:7910"));
        assert_eq!(key_id("http://127.0.0.1:8000/mcp").as_deref(), Some("127.0.0.1:8000"));
        assert_eq!(key_id("http://[::1]:7910/mcp").as_deref(), Some("[::1]:7910"));
        assert_eq!(key_id("not a url"), None);
    }

    fn keys(entries: &[(&str, &str)]) -> serde_json::Map<String, Value> {
        entries.iter().map(|(id, k)| (id.to_string(), Value::String(k.to_string()))).collect()
    }

    #[test]
    fn the_key_of_the_server_setting_follows_it_to_another_ip() {
        let lan = target("http://192.168.1.200:7910/mcp", TargetSource::Server);
        let tailscale = target("http://100.64.1.2:7910/mcp", TargetSource::Server);
        let other_port = target("http://100.64.1.2:8000/mcp", TargetSource::Server);
        assert_eq!(slot(&lan), slot(&tailscale));
        assert_eq!(slot(&lan), slot(&other_port));
        // the key taken over the LAN is the one sent to the same center over Tailscale
        let stored = keys(&[(SERVER_SLOT, "k-lan")]);
        assert_eq!(pick(&stored, &lan), Some(("k-lan".to_string(), false)));
        assert_eq!(pick(&stored, &tailscale), Some(("k-lan".to_string(), false)));
        assert_eq!(pick(&stored, &other_port), Some(("k-lan".to_string(), false)));
        // no key yet: none is sent (the 401 makes `recover` ask, which the center answers only inside its ranges)
        assert_eq!(pick(&keys(&[]), &tailscale), None);
    }

    #[test]
    fn another_center_gets_its_own_key_in_place_of_the_old_one() {
        // `recover` stores the key the other center handed out under the target's slot: the same one the next `pick` reads.
        let other = target("http://192.168.1.50:7910/mcp", TargetSource::Server);
        let mut stored = keys(&[(SERVER_SLOT, "k-old")]);
        assert_eq!(pick(&stored, &other).map(|(k, _)| k).as_deref(), Some("k-old"), "sent first, refused by the other center (401)");
        stored.insert(slot(&other).unwrap(), Value::String("k-new".into()));
        assert_eq!(pick(&stored, &other), Some(("k-new".to_string(), false)));
        assert_eq!(stored.len(), 1, "one key for the one server setting");
    }

    #[test]
    fn a_key_kept_per_host_and_port_by_an_earlier_version_is_taken_over() {
        let lan = target("http://192.168.1.200:7910/mcp", TargetSource::Server);
        let tailscale = target("http://100.64.1.2:7910/mcp", TargetSource::Server);
        // the IP it was kept under
        let stored = keys(&[("192.168.1.200:7910", "k-lan"), ("127.0.0.1:7910", "k-attached")]);
        assert_eq!(pick(&stored, &lan), Some(("k-lan".to_string(), true)));
        // the IP already changed: the one key kept for a center on another host (an attached center's is never sent away)
        assert_eq!(pick(&stored, &tailscale), Some(("k-lan".to_string(), true)));
        // two such keys: which center is meant is unknown, none is sent
        let two = keys(&[("192.168.1.200:7910", "a"), ("192.168.1.50:7910", "b")]);
        assert_eq!(pick(&two, &tailscale), None);
        assert_eq!(pick(&keys(&[("127.0.0.1:7910", "k-attached")]), &tailscale), None);
        // a server on this Mac kept under its own host:port
        let local = target("http://127.0.0.1:7910/mcp", TargetSource::Server);
        assert_eq!(pick(&keys(&[("127.0.0.1:7910", "k")]), &local), Some(("k".to_string(), true)));
        // once taken over, the slot wins and nothing is copied again
        let migrated = keys(&[(SERVER_SLOT, "k-lan"), ("192.168.1.200:7910", "k-lan"), ("192.168.1.50:7910", "b")]);
        assert_eq!(pick(&migrated, &tailscale), Some(("k-lan".to_string(), false)));
    }

    #[test]
    fn a_key_handed_out_is_stored_in_the_slot_of_the_target() {
        // a server: in the one slot of the setting, not under the host:port asked (`recover` saves through `put`)
        let tailscale = target("http://100.64.1.2:7910/mcp", TargetSource::Server);
        let mut stored = keys(&[(SERVER_SLOT, "k-old")]);
        assert!(put(&mut stored, &tailscale, "k-new"));
        assert_eq!(stored, keys(&[(SERVER_SLOT, "k-new")]));
        // an attached center: under its host:port, the server's key untouched
        let attached = target("http://127.0.0.1:7910/mcp", TargetSource::Sidecar);
        assert!(put(&mut stored, &attached, "k-attached"));
        assert_eq!(stored, keys(&[(SERVER_SLOT, "k-new"), ("127.0.0.1:7910", "k-attached")]));
        // no place: nothing stored
        assert!(!put(&mut stored, &target("not a url", TargetSource::Sidecar), "k"));
        assert_eq!(stored.len(), 2);
    }

    #[test]
    fn a_key_taken_over_is_copied_only_into_an_empty_slot() {
        let tailscale = target("http://100.64.1.2:7910/mcp", TargetSource::Server);
        let mut stored = keys(&[("192.168.1.200:7910", "k-lan")]);
        let (key, taken_over) = pick(&stored, &tailscale).unwrap();
        assert!(taken_over);
        assert!(take_over(&mut stored, &key));
        assert_eq!(stored, keys(&[(SERVER_SLOT, "k-lan"), ("192.168.1.200:7910", "k-lan")]));
        assert_eq!(pick(&stored, &tailscale), Some(("k-lan".to_string(), false)));
        // `recover` stored a newer key after `pick` looked: the old one does not overwrite it
        let mut raced = keys(&[("192.168.1.200:7910", "k-lan")]);
        let (old, _) = pick(&raced, &tailscale).unwrap();
        assert!(put(&mut raced, &tailscale, "k-new"));
        assert!(!take_over(&mut raced, &old));
        assert_eq!(key_of(&raced, SERVER_SLOT).as_deref(), Some("k-new"));
        // an empty string is no key
        let mut empty = keys(&[(SERVER_SLOT, "")]);
        assert!(take_over(&mut empty, "k-lan"));
        assert_eq!(key_of(&empty, SERVER_SLOT).as_deref(), Some("k-lan"));
    }

    #[test]
    fn a_localhost_key_is_never_sent_away() {
        assert!(loopback("localhost:7910") && loopback("LocalHost:7910") && loopback("127.0.0.1:7910") && loopback("[::1]:7910"));
        assert!(!loopback("192.168.1.200:7910") && !loopback("example.com:7910"));
        let tailscale = target("http://100.64.1.2:7910/mcp", TargetSource::Server);
        assert_eq!(pick(&keys(&[("localhost:7910", "k-attached")]), &tailscale), None);
        let stored = keys(&[("LOCALHOST:7910", "k-attached"), ("192.168.1.200:7910", "k-lan")]);
        assert_eq!(pick(&stored, &tailscale), Some(("k-lan".to_string(), true)));
    }

    #[test]
    fn an_attached_center_keeps_its_key_per_host_and_port() {
        let attached = target("http://127.0.0.1:7910/mcp", TargetSource::Sidecar);
        assert_eq!(slot(&attached).as_deref(), Some("127.0.0.1:7910"));
        let stored = keys(&[("127.0.0.1:7910", "k-attached"), (SERVER_SLOT, "k-server")]);
        assert_eq!(pick(&stored, &attached), Some(("k-attached".to_string(), false)));
        // never the server's key, and no taking over
        assert_eq!(pick(&keys(&[(SERVER_SLOT, "k-server"), ("192.168.1.200:7910", "x")]), &attached), None);
        assert_eq!(pick(&keys(&[("127.0.0.1:8000", "k")]), &attached), None);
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

    fn within<T>(f: impl std::future::Future<Output = T>) -> impl std::future::Future<Output = Result<T, tokio::time::error::Elapsed>> {
        tokio::time::timeout(Duration::from_secs(5), f)
    }

    #[tokio::test]
    async fn a_request_held_back_does_not_wait_at_the_gate() {
        let id = "test-held-back:1";
        remember_failure(id, "refused a moment ago");
        // another request is asking the center (it holds the gate for up to the request's timeout)
        let gate = gate(id);
        let _asking = gate.lock().await;
        let asked = std::cell::Cell::new(false);
        let got = within(one_at_a_time(id, false, || false, || async {
            asked.set(true);
            Ok(true)
        }))
        .await
        .expect("answered while the gate is held");
        assert_eq!(got, Err("refused a moment ago".to_string()));
        assert!(!asked.get(), "the center is not asked");
        forget_failure(id);
    }

    #[tokio::test]
    async fn a_stored_newer_key_is_used_without_the_gate() {
        let id = "test-newer-key:1";
        let gate = gate(id);
        let _asking = gate.lock().await;
        let got = within(one_at_a_time(id, false, || true, || async { Err("not asked".to_string()) })).await.expect("answered while the gate is held");
        assert_eq!(got, Ok(true));
    }

    #[tokio::test]
    async fn a_request_not_held_back_waits_for_the_one_asking_and_takes_its_refusal() {
        let id = "test-waits:1";
        let gate = gate(id);
        let asking = gate.lock().await;
        let asked = std::cell::Cell::new(0);
        let waiting = one_at_a_time(id, false, || false, || async {
            asked.set(asked.get() + 1);
            Ok(true)
        });
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(50), &mut waiting).await.is_err(), "waits at the gate");
        // the one asking is refused and leaves the gate
        remember_failure(id, "refused");
        drop(asking);
        assert_eq!(within(&mut waiting).await.unwrap(), Err("refused".to_string()));
        assert_eq!(asked.get(), 0, "only the one that still has to ask goes to the center");
        forget_failure(id);
    }

    #[tokio::test]
    async fn the_user_asking_is_never_held_back_and_a_result_is_remembered() {
        let id = "test-force:1";
        remember_failure(id, "old refusal");
        assert_eq!(one_at_a_time(id, true, || false, || async { Err("refused again".to_string()) }).await, Err("refused again".to_string()));
        assert_eq!(held_back_now(id, false).as_deref(), Some("refused again"));
        assert_eq!(held_back_now(id, true), None);
        // a key: the refusal is forgotten
        assert_eq!(one_at_a_time(id, true, || false, || async { Ok(true) }).await, Ok(true));
        assert_eq!(held_back_now(id, false), None);
        // the center does not refuse us: nothing to remember
        assert_eq!(one_at_a_time(id, false, || false, || async { Ok(false) }).await, Ok(false));
        assert_eq!(held_back_now(id, false), None);
    }

    #[test]
    fn the_answer_is_a_key_or_a_reason() {
        assert_eq!(read_answer(200, r#"{"key":"abc"}"#).as_deref(), Ok("abc"));
        assert!(read_answer(200, "{}").is_err());
        assert!(read_answer(200, "<html>").is_err());
        let e = read_answer(403, r#"{"error":"forbidden"}"#).unwrap_err();
        assert!(e.contains("keyRanges") && e.contains("範囲の内の IP") && e.contains("IP を替えても"), "{e}");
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
