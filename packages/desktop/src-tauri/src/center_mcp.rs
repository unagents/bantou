//! Which center the desktop talks to, and with what credential.
//!
//! The webview never talks to the center directly: its GraphQL documents go through `center_graphql.rs`, which asks
//! this module where to send them. The target is chosen on every request from the stored settings (`select_target`),
//! so changing `server` / `remote` / port / token / enabled takes effect on the next request. Every request carries
//! `Authorization: Bearer <credential>`: the own center's token, the key a server center handed out
//! (`center_key.rs`), or the token pasted with a connection snippet of an earlier version.
//!
//! (The MCP client that used to live here is gone: the screens' data comes by GraphQL only. The URL kept in the
//! settings and in `Target` is still the center's `/mcp` URL; the other paths are derived from its origin.)

use crate::center::{load_settings, CenterSettings};
use crate::error::{CmdResult, CommandError};
use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

const MCP_PATH: &str = "/mcp";

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetSource {
    /// `remote` (a pasted connection snippet) from the settings.
    Remote,
    /// The sidecar center this app starts.
    Sidecar,
    /// `server` from the settings: a center running as a server (bantou-center), named by its IP. Its credential is
    /// the key the center hands out (`center_key.rs`), or the bearer typed with it.
    Server,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub url: String,
    /// Bearer token to send. None: send no Authorization header.
    pub token: Option<String>,
    pub source: TargetSource,
    /// The token was typed by the user for a `server` (bearer in the settings): the center's key is neither asked for nor used.
    pub user_token: bool,
}

/// A connection URL in its one canonical form: repeated slashes in the path collapse to one, a
/// trailing `/` is dropped, and an empty path (`http://host:7910`, `http://host:7910/`) becomes `/mcp`.
/// Every way a URL enters (paste, save, load, send) goes through this. Unparsable input is returned as is.
pub(crate) fn normalize_remote(u: &str) -> String {
    let Ok(mut url) = reqwest::Url::parse(u.trim()) else {
        return u.to_string();
    };
    let mut path = String::new();
    for seg in url.path().split('/').filter(|s| !s.is_empty()) {
        path.push('/');
        path.push_str(seg);
    }
    if path.is_empty() {
        path = MCP_PATH.to_string();
    }
    url.set_path(&path);
    url.to_string()
}

/// Host to dial for the sidecar: always loopback. The center listens on every address, and the IP
/// picked in the settings (`bind`) is only for the connection settings handed to others.
const SIDECAR_HOST: &str = "127.0.0.1";

/// Env var that hands our sidecar center the launcher key, and the header that carries it on calls to that sidecar.
/// The center treats only those calls as coming from the place that started it (the center's `launcher.ts`): they may read
/// and write the center-internal settings (extra MCP servers, external memory). A pasted remote center never gets the key.
pub const LAUNCHER_KEY_ENV: &str = "BANTOU_CENTER_LAUNCHER_KEY";
pub(crate) const LAUNCHER_HEADER: &str = "x-bantou-launcher";
/// The URL our running sidecar answers on (set when it is started, cleared when it is stopped).
static LAUNCHER_URL: Mutex<Option<String>> = Mutex::new(None);

/// The launcher key of this app run (random, never stored).
pub fn launcher_key() -> &'static str {
    static KEY: OnceLock<String> = OnceLock::new();
    KEY.get_or_init(crate::center::mint_token)
}

/// The MCP URL of our own sidecar on `port`.
pub fn sidecar_url(port: u32) -> String {
    format!("http://{}:{}{MCP_PATH}", SIDECAR_HOST, port)
}

/// Record (or clear) the URL of the sidecar we started: calls to it carry the launcher key.
pub(crate) fn set_launcher_url(url: Option<String>) {
    *LAUNCHER_URL.lock().unwrap() = url;
}

/// Serialises the tests that set the process-wide launcher URL.
#[cfg(test)]
pub(crate) static LAUNCHER_TEST_LOCK: Mutex<()> = Mutex::new(());

/// Whether `url` is the recorded sidecar URL (tests).
#[cfg(test)]
pub(crate) fn launcher_url_is(url: &str) -> bool {
    LAUNCHER_URL.lock().unwrap().as_deref() == Some(url)
}

/// The launcher key when `url` is our running sidecar, else None.
fn launcher_for(url: &str) -> Option<&'static str> {
    (LAUNCHER_URL.lock().unwrap().as_deref() == Some(url)).then(launcher_key)
}

/// The MCP URL of a server center at `host` (an IP) and `port`.
pub fn server_url(host: &str, port: u32) -> String {
    if host.contains(':') {
        format!("http://[{host}]:{port}{MCP_PATH}")
    } else {
        format!("http://{host}:{port}{MCP_PATH}")
    }
}

/// Where to connect: our own sidecar when the center is enabled (a stored `server` / `remote` is kept but
/// ignored), else the stored `server` (its token when it has one, else the key added by `target`), else the stored `remote` of an earlier
/// version if any, else nowhere.
pub fn select_target(s: &CenterSettings) -> Option<Target> {
    if s.enabled {
        return Some(Target {
            url: sidecar_url(s.port),
            token: Some(s.token.clone()).filter(|t| !t.is_empty()),
            source: TargetSource::Sidecar,
            user_token: false,
        });
    }
    if let Some(v) = &s.server {
        return Some(Target { url: server_url(&v.host, v.port()), token: v.token.clone(), source: TargetSource::Server, user_token: v.token.is_some() });
    }
    s.remote.as_ref().map(|r| Target { url: normalize_remote(&r.url), token: r.token.clone(), source: TargetSource::Remote, user_token: false })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CenterConnection {
    /// MCP endpoint in use. None: no target (center disabled and no `remote`).
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<TargetSource>,
    connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_error: Option<String>,
}

const NO_TARGET: &str = "接続先が無い（center を起動するか、server の IP を入れる）";

/// The center in use, with the credential to send: `select_target` plus the remembered key of a center that takes one.
/// Every request to the center goes through this.
pub(crate) fn target(app: &tauri::AppHandle) -> CmdResult<Target> {
    let mut t = select_target(&load_settings(app)?).ok_or_else(|| CommandError::other(NO_TARGET))?;
    crate::center_key::apply(app, &mut t);
    Ok(t)
}

/// Where the GraphQL documents of the screens go: `<origin of the MCP url>/graphql` and the Bearer header of the center in use.
/// Only the Rust side holds it (`center_graphql.rs` sends the requests): the webview never sees the token.
#[derive(PartialEq, Serialize)]
pub struct GraphqlTarget {
    pub url: String,
    pub headers: std::collections::BTreeMap<String, String>,
}

// `headers` holds the Bearer token and the launcher key: `{:?}` (a log, an `assert_eq!` failure) shows the names only.
impl std::fmt::Debug for GraphqlTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let masked: std::collections::BTreeMap<&str, &str> = self.headers.keys().map(|k| (k.as_str(), "***")).collect();
        f.debug_struct("GraphqlTarget").field("url", &self.url).field("headers", &masked).finish()
    }
}

pub(crate) fn graphql_target_of(t: &Target) -> Result<GraphqlTarget, String> {
    let url = crate::terminal::center_url(&t.url, &["graphql"])?;
    let mut headers = std::collections::BTreeMap::new();
    if let Some(token) = t.token.as_deref() {
        headers.insert("authorization".to_string(), format!("Bearer {token}"));
    }
    // Only our own sidecar gets the launcher key (as on the MCP calls): it lets `centerInfo { launcher }` say this screen started the center.
    if let Some(k) = launcher_for(&t.url) {
        headers.insert(LAUNCHER_HEADER.to_string(), k.to_string());
    }
    Ok(GraphqlTarget { url: url.to_string(), headers })
}

/// What `center_connection` says about `t`: whether the center answers a GraphQL document, through the same code that
/// carries the screens' data.
pub(crate) async fn connection_of(graphql: &reqwest::Client, t: Target) -> CenterConnection {
    let checked = match graphql_target_of(&t) {
        Ok(g) => crate::center_graphql::probe(graphql, &g).await,
        Err(e) => Err(e),
    };
    if let Err(e) = &checked {
        log::warn!("center graphql probe: {e}");
    }
    CenterConnection { url: Some(t.url), source: Some(t.source), connected: checked.is_ok(), last_error: checked.err() }
}

impl CenterConnection {
    pub(crate) fn is_connected(&self) -> bool {
        self.connected
    }

    pub(crate) fn reason(&self) -> Option<&str> {
        self.last_error.as_deref()
    }
}

/// Where the desktop is connecting to and whether the center answers right now. `force`: ask for a key again even
/// when the center refused one a moment ago (`center_key::recover`).
pub(crate) async fn check_connection(app: &tauri::AppHandle, force: bool) -> CenterConnection {
    let Ok(t) = target(app) else {
        return CenterConnection { url: None, source: None, connected: false, last_error: Some(NO_TARGET.to_string()) };
    };
    let graphql = app.state::<crate::center_graphql::GraphqlFetches>().client.clone();
    let mut conn = connection_of(&graphql, t.clone()).await;
    if !conn.connected {
        // A center that takes a key and refuses us: ask for the key (first connection, design 2.4) and look again.
        match crate::center_key::recover(app, &graphql, &t, force).await {
            Ok(true) => {
                if let Ok(t) = target(app) {
                    conn = connection_of(&graphql, t).await;
                }
            }
            Ok(false) => {}
            Err(e) => conn.last_error = Some(e),
        }
    }
    conn
}

/// Where the desktop is connecting to and whether the center answers right now (GraphQL). `force` is set by the
/// user's own "refresh" in the dialogs: a refused request for a key is then repeated at once.
#[tauri::command]
pub async fn center_connection(app: tauri::AppHandle, force: Option<bool>) -> CmdResult<CenterConnection> {
    Ok(check_connection(&app, force.unwrap_or(false)).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    // -- target selection ------------------------------------------------------------

    fn settings(enabled: bool, remote: Option<&str>) -> CenterSettings {
        CenterSettings {
            enabled,
            remote: remote.map(|u| crate::center::CenterRemote { url: u.to_string(), token: Some("remote-token-123".into()) }),
            token: "sidecar-token-123".into(),
            ..CenterSettings::default()
        }
    }

    #[test]
    fn graphql_target_is_the_graphql_path_of_the_mcp_origin_with_the_bearer() {
        // LAUNCHER_URL is process-wide: a parallel test that records this very URL as the own sidecar would add the
        // launcher header here, so hold the lock those tests take (none of them leaves the URL set).
        let _g = LAUNCHER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let t = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok".into()), source: TargetSource::Sidecar, user_token: false };
        let g = graphql_target_of(&t).unwrap();
        assert_eq!(g.url, "http://127.0.0.1:7920/graphql");
        assert_eq!(g.headers.get("authorization").map(String::as_str), Some("Bearer tok"));
        let none = Target { token: None, ..t };
        assert!(graphql_target_of(&none).unwrap().headers.is_empty());
    }

    #[test]
    fn graphql_target_debug_does_not_show_the_header_values() {
        let t = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok-SECRET".into()), source: TargetSource::Sidecar, user_token: false };
        let shown = format!("{:?}", graphql_target_of(&t).unwrap());
        assert!(!shown.contains("tok-SECRET") && !shown.contains("Bearer"), "{shown}");
        assert!(shown.contains("authorization") && shown.contains("/graphql"), "{shown}");
    }

    #[test]
    fn graphql_target_carries_the_launcher_key_only_for_the_own_sidecar() {
        let _g = LAUNCHER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let own = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok".into()), source: TargetSource::Sidecar, user_token: false };
        let other = Target { url: "http://10.0.0.2:7920/mcp".into(), ..own.clone() };
        set_launcher_url(Some(own.url.clone()));
        let a = graphql_target_of(&own).unwrap();
        let b = graphql_target_of(&other).unwrap();
        set_launcher_url(None);
        assert_eq!(a.headers.get(LAUNCHER_HEADER).map(String::as_str), Some(launcher_key()));
        assert_eq!(b.headers.get(LAUNCHER_HEADER), None);
        assert_eq!(graphql_target_of(&own).unwrap().headers.get(LAUNCHER_HEADER), None, "cleared when the sidecar stops");
    }

    #[test]
    fn target_none_when_disabled_and_no_remote() {
        assert_eq!(select_target(&settings(false, None)), None);
    }

    #[test]
    fn target_sidecar_when_enabled() {
        let t = select_target(&CenterSettings { port: 7920, ..settings(true, None) }).unwrap();
        assert_eq!(
            t,
            Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("sidecar-token-123".into()), source: TargetSource::Sidecar, user_token: false }
        );
    }

    #[test]
    fn target_sidecar_wins_over_stored_remote_when_enabled() {
        let s = settings(true, Some("http://mac200:7910/mcp"));
        let t = select_target(&s).unwrap();
        assert_eq!(t.source, TargetSource::Sidecar);
        assert_eq!(t.url, "http://127.0.0.1:7910/mcp");
        assert_eq!(t.token.as_deref(), Some("sidecar-token-123"));
        // the stored remote is untouched, and OFF uses it again
        assert_eq!(s.remote.as_ref().map(|r| r.url.as_str()), Some("http://mac200:7910/mcp"));
        let off = CenterSettings { enabled: false, ..s };
        let t = select_target(&off).unwrap();
        assert_eq!(t.source, TargetSource::Remote);
        assert_eq!(t.url, "http://mac200:7910/mcp");
        assert_eq!(t.token.as_deref(), Some("remote-token-123"));
        assert!(off.remote.is_some());
    }

    #[test]
    fn target_without_any_token_sends_none() {
        let s = CenterSettings { token: String::new(), ..settings(true, None) };
        assert_eq!(select_target(&s).unwrap().token, None);
    }

    #[test]
    fn target_remote_works_when_sidecar_disabled() {
        let t = select_target(&settings(false, Some("http://mac200:7910"))).unwrap();
        assert_eq!(t.url, "http://mac200:7910/mcp");
    }

    #[test]
    fn target_server_is_the_ip_with_the_default_or_the_changed_port_and_carries_no_token() {
        use crate::center::CenterServer;
        let with = |enabled: bool, host: &str, port: Option<u32>, remote: Option<&str>| CenterSettings {
            server: Some(CenterServer { host: host.into(), port, token: None }),
            ..settings(enabled, remote)
        };
        let t = select_target(&with(false, "192.168.1.200", None, None)).unwrap();
        assert_eq!(t.url, "http://192.168.1.200:7910/mcp");
        assert_eq!(t.source, TargetSource::Server);
        // the key is added by `target` (center_key.rs), never the sidecar's token
        assert_eq!(t.token, None);
        assert_eq!(select_target(&with(false, "192.168.1.200", Some(8000), None)).unwrap().url, "http://192.168.1.200:8000/mcp");
        assert_eq!(select_target(&with(false, "::1", None, None)).unwrap().url, "http://[::1]:7910/mcp");
        // wins over a remote pasted with an earlier version; the own center wins over both
        assert_eq!(select_target(&with(false, "10.0.0.1", None, Some("http://other:7910/mcp"))).unwrap().source, TargetSource::Server);
        assert_eq!(select_target(&with(true, "10.0.0.1", None, None)).unwrap().source, TargetSource::Sidecar);
        assert_eq!(serde_json::to_value(TargetSource::Server).unwrap(), "server");
    }

    #[test]
    fn a_server_with_a_token_uses_it_as_the_bearer_and_skips_the_key() {
        use crate::center::CenterServer;
        let with = |token: Option<&str>| CenterSettings {
            server: Some(CenterServer { host: "10.0.0.1".into(), port: None, token: token.map(str::to_string) }),
            ..settings(false, None)
        };
        let t = select_target(&with(Some("typed"))).unwrap();
        assert_eq!((t.source, t.token.as_deref(), t.user_token), (TargetSource::Server, Some("typed"), true));
        assert!(!crate::center_key::applies(&t, false) && !crate::center_key::applies(&t, true));
        let t = select_target(&with(None)).unwrap();
        assert_eq!((t.token.as_deref(), t.user_token), (None, false));
        assert!(crate::center_key::applies(&t, false));
        // the own center still wins
        let on = CenterSettings { enabled: true, ..with(Some("typed")) };
        assert_eq!(select_target(&on).unwrap().source, TargetSource::Sidecar);
    }

    #[test]
    fn target_remote_keeps_explicit_path() {
        let t = select_target(&settings(false, Some("http://h:1/custom"))).unwrap();
        assert_eq!(t.url, "http://h:1/custom");
    }

    #[test]
    fn sidecar_is_dialed_on_loopback_whatever_ip_is_picked() {
        for bind in ["", "0.0.0.0", "192.168.1.5", "fe80::1", "10.9.9.9"] {
            let t = select_target(&CenterSettings { bind: bind.into(), ..settings(true, None) }).unwrap();
            assert_eq!(t.url, "http://127.0.0.1:7910/mcp", "{bind}");
        }
    }

    #[test]
    fn normalize_remote_gives_one_form_for_every_spelling() {
        for (given, want) in [
            ("http://h:7910", "http://h:7910/mcp"),
            ("http://h:7910/", "http://h:7910/mcp"),
            ("http://h:7910//", "http://h:7910/mcp"),
            ("http://h:7910/mcp", "http://h:7910/mcp"),
            ("http://h:7910/mcp/", "http://h:7910/mcp"),
            ("http://h:7910//mcp", "http://h:7910/mcp"),
            ("http://h:7910///mcp//", "http://h:7910/mcp"),
            ("  http://h:7910//mcp  ", "http://h:7910/mcp"),
            ("http://h:7910/custom//x/", "http://h:7910/custom/x"),
            ("https://h//mcp", "https://h/mcp"),
            ("http://[fd7a::5]:7910//mcp/", "http://[fd7a::5]:7910/mcp"),
            ("http://h:7910//mcp?x=1", "http://h:7910/mcp?x=1"),
        ] {
            assert_eq!(normalize_remote(given), want, "{given}");
            // idempotent
            assert_eq!(normalize_remote(want), want, "{want}");
        }
        // not a url: untouched
        assert_eq!(normalize_remote("nope//"), "nope//");
    }

    #[test]
    fn select_target_normalizes_a_stored_remote() {
        for stored in ["http://h:7910/", "http://h:7910//mcp", "http://h:7910/mcp/"] {
            let t = select_target(&settings(false, Some(stored))).unwrap();
            assert_eq!(t.url, "http://h:7910/mcp", "{stored}");
        }
    }

}
