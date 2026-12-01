//! MCP client to the center (`packages/center`, Streamable HTTP at `/mcp`).
//!
//! The webview never talks to the center directly: it goes through the Tauri commands below.
//! JSON-RPC is built by hand on top of `reqwest` (already a dependency) instead of pulling in an
//! MCP SDK crate; the surface needed is `initialize`, `ping` and `tools/call`.
//!
//! The target is chosen on every call from the stored settings (`select_target`), so changing
//! `remote` / port / token / enabled takes effect on the next call. Every request carries
//! `Authorization: Bearer <token>` (the sidecar's own token, or the one pasted with the remote
//! connection snippet). A session is bound to its URL and token; when
//! the center restarts (or drops the session) it answers 404 to our session id and we initialize
//! again once and retry.

use crate::center::{load_settings, CenterSettings};
use crate::error::{CmdResult, CommandError};
use crate::terminal::clip_body;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Manager;

const MCP_PATH: &str = "/mcp";
const PROTOCOL_VERSION: &str = "2025-06-18";
const SESSION_HEADER: &str = "mcp-session-id";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// `initialize` / `ping` / the initialized notification.
const SHORT_TIMEOUT: Duration = Duration::from_secs(10);
/// `tools/call`: a call can wait for the center for minutes.
const CALL_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetSource {
    /// `remote` (a pasted connection snippet) from the settings.
    Remote,
    /// The sidecar center this app starts.
    Sidecar,
    /// `server` from the settings: a center running as a server (bantou-center), named by its IP. Its credential is
    /// the key the center hands out (`center_key.rs`).
    Server,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub url: String,
    /// Bearer token to send. None: send no Authorization header.
    pub token: Option<String>,
    pub source: TargetSource,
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

/// `url` for an error message shown to the user: no credentials, no query (a token must not leak).
fn redact_url(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(mut u) => {
            let _ = u.set_username("");
            let _ = u.set_password(None);
            u.set_query(None);
            u.set_fragment(None);
            u.to_string()
        }
        Err(_) => url.split(['?', '#']).next().unwrap_or("").to_string(),
    }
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
/// ignored), else the stored `server` (its key is added by `target`), else the stored `remote` of an earlier
/// version if any, else nowhere.
pub fn select_target(s: &CenterSettings) -> Option<Target> {
    if s.enabled {
        return Some(Target {
            url: sidecar_url(s.port),
            token: Some(s.token.clone()).filter(|t| !t.is_empty()),
            source: TargetSource::Sidecar,
        });
    }
    if let Some(v) = &s.server {
        return Some(Target { url: server_url(&v.host, v.port()), token: None, source: TargetSource::Server });
    }
    s.remote.as_ref().map(|r| Target { url: normalize_remote(&r.url), token: r.token.clone(), source: TargetSource::Remote })
}

#[derive(Debug, PartialEq)]
enum McpError {
    /// The center no longer knows our session id (HTTP 404 on a session request).
    SessionGone,
    /// Anything else, already phrased for the user.
    Failed(String),
}

impl McpError {
    fn failed(msg: impl Into<String>) -> Self {
        Self::Failed(msg.into())
    }

    /// The message, for the log.
    fn describe(&self) -> &str {
        match self {
            Self::SessionGone => "MCP session が切れた",
            Self::Failed(m) => m,
        }
    }

    fn message(self) -> String {
        match self {
            Self::SessionGone => "MCP session が切れた".to_string(),
            Self::Failed(m) => m,
        }
    }
}

#[derive(Clone, Debug)]
struct Session {
    url: String,
    token: Option<String>,
    /// None when the server is stateless (no `mcp-session-id` header issued).
    id: Option<String>,
    protocol: String,
}

struct Reply {
    status: u16,
    content_type: String,
    session_id: Option<String>,
    body: String,
}

/// JSON-RPC messages carried by a response body: a JSON value (object or batch) or an SSE stream.
fn parse_messages(content_type: &str, body: &str) -> Vec<Value> {
    if content_type.contains("text/event-stream") {
        let mut out = Vec::new();
        let mut data: Vec<&str> = Vec::new();
        let flush = |data: &mut Vec<&str>, out: &mut Vec<Value>| {
            if !data.is_empty() {
                if let Ok(v) = serde_json::from_str::<Value>(&data.join("\n")) {
                    out.push(v);
                }
                data.clear();
            }
        };
        for line in body.lines() {
            if line.is_empty() {
                flush(&mut data, &mut out);
            } else if let Some(rest) = line.strip_prefix("data:") {
                data.push(rest.strip_prefix(' ').unwrap_or(rest));
            }
        }
        flush(&mut data, &mut out);
        return out;
    }
    match serde_json::from_str::<Value>(body) {
        Ok(Value::Array(a)) => a,
        Ok(v) => vec![v],
        Err(_) => Vec::new(),
    }
}

/// The `result` of the response with `id`, or its JSON-RPC error.
fn pick_response(messages: &[Value], id: u64) -> Result<Value, McpError> {
    let m = messages
        .iter()
        .find(|m| m.get("id").and_then(Value::as_u64) == Some(id) && (m.get("result").is_some() || m.get("error").is_some()))
        .ok_or_else(|| McpError::failed("応答に該当する JSON-RPC response が無い"))?;
    if let Some(e) = m.get("error") {
        let code = e.get("code").and_then(Value::as_i64).unwrap_or(0);
        let msg = e.get("message").and_then(Value::as_str).unwrap_or("(no message)");
        return Err(McpError::failed(format!("MCP error {code}: {msg}")));
    }
    Ok(m["result"].clone())
}

/// Text of a tool result's `content` blocks.
fn tool_text(result: &Value) -> String {
    result
        .get("content")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| c.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

pub struct CenterClient {
    http: reqwest::Client,
    session: tokio::sync::Mutex<Option<Session>>,
    next_id: AtomicU64,
    last_error: Mutex<Option<String>>,
}

impl Default for CenterClient {
    fn default() -> Self {
        crate::ensure_crypto_provider();
        Self {
            http: reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT).build().expect("reqwest client"),
            session: tokio::sync::Mutex::new(None),
            next_id: AtomicU64::new(1),
            last_error: Mutex::new(None),
        }
    }
}

impl CenterClient {
    fn id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    async fn post(
        &self,
        url: &str,
        token: Option<&str>,
        session: Option<&Session>,
        body: &Value,
        timeout: Duration,
    ) -> Result<Reply, McpError> {
        let mut req = self
            .http
            .post(url)
            .timeout(timeout)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(body.to_string());
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        if let Some(k) = launcher_for(url) {
            req = req.header(LAUNCHER_HEADER, k);
        }
        if let Some(s) = session {
            if let Some(id) = &s.id {
                req = req.header(SESSION_HEADER, id);
            }
            req = req.header("mcp-protocol-version", &s.protocol);
        }
        let resp = req.send().await.map_err(|e| McpError::failed(format!("{url} に接続できない: {e}")))?;
        let status = resp.status().as_u16();
        let header = |n: &str| resp.headers().get(n).and_then(|v| v.to_str().ok()).map(str::to_string);
        let content_type = header("content-type").unwrap_or_default();
        let session_id = header(SESSION_HEADER);
        let body = resp.text().await.map_err(|e| McpError::failed(format!("応答の読み取りに失敗: {e}")))?;
        Ok(Reply { status, content_type, session_id, body })
    }

    /// `initialize` + `notifications/initialized`. The new session replaces any previous one.
    async fn initialize(&self, url: &str, token: Option<&str>) -> Result<Session, McpError> {
        let id = self.id();
        let req = json!({
            "jsonrpc": "2.0", "id": id, "method": "initialize",
            "params": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "bantou-desktop", "version": env!("CARGO_PKG_VERSION") },
            },
        });
        let r = self.post(url, token, None, &req, SHORT_TIMEOUT).await.inspect_err(|e| {
            log::warn!("center MCP initialize: {}", e.describe());
        })?;
        if !(200..300).contains(&r.status) {
            log::warn!("center MCP initialize: HTTP {}: {}", r.status, clip_body(&r.body));
        }
        if r.status == 401 {
            return Err(McpError::failed(unauthorized(url, token)));
        }
        if !(200..300).contains(&r.status) {
            return Err(McpError::failed(format!("initialize が HTTP {} で失敗 ({}): {}", r.status, redact_url(url), snippet(&r.body))));
        }
        let result = pick_response(&parse_messages(&r.content_type, &r.body), id)?;
        let session = Session {
            url: url.to_string(),
            token: token.map(str::to_string),
            id: r.session_id,
            protocol: result
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(PROTOCOL_VERSION)
                .to_string(),
        };
        let note = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        let n = self.post(url, token, Some(&session), &note, SHORT_TIMEOUT).await.inspect_err(|e| {
            log::warn!("center MCP notifications/initialized: {}", e.describe());
        })?;
        if !(200..300).contains(&n.status) {
            log::warn!("center MCP notifications/initialized: HTTP {}: {}", n.status, clip_body(&n.body));
            return Err(McpError::failed(format!("initialized 通知が HTTP {} で失敗 ({}): {}", n.status, redact_url(url), snippet(&n.body))));
        }
        Ok(session)
    }

    /// The live session for `url` + `token`, initializing when there is none (or it belongs to
    /// another URL or token).
    async fn ensure(&self, url: &str, token: Option<&str>) -> Result<Session, McpError> {
        let mut g = self.session.lock().await;
        if let Some(s) = g.as_ref() {
            if s.url == url && s.token.as_deref() == token {
                return Ok(s.clone());
            }
        }
        *g = None;
        let s = self.initialize(url, token).await?;
        *g = Some(s.clone());
        Ok(s)
    }

    /// Forget `dead` unless a newer session has already replaced it.
    async fn invalidate(&self, dead: &Session) {
        let mut g = self.session.lock().await;
        if g.as_ref().is_some_and(|s| s.url == dead.url && s.id == dead.id) {
            *g = None;
        }
    }

    async fn request_once(
        &self,
        url: &str,
        token: Option<&str>,
        method: &str,
        params: &Value,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        let session = self.ensure(url, token).await?;
        let id = self.id();
        let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let what = match params.get("name").and_then(Value::as_str) {
            Some(tool) => format!("{method} {tool}"),
            None => method.to_string(),
        };
        let r = match self.post(url, token, Some(&session), &req, timeout).await {
            Ok(r) => r,
            Err(e) => {
                log::warn!("center MCP {what}: {}", e.describe());
                return Err(e);
            }
        };
        if (200..300).contains(&r.status) {
            // `ping` runs on every connection probe: only `tools/call` is logged when it works.
            if method == "tools/call" {
                log::info!("center MCP {what}: HTTP {}", r.status);
            }
        } else {
            log::warn!("center MCP {what}: HTTP {}: {}", r.status, clip_body(&r.body));
        }
        if r.status == 401 {
            return Err(McpError::failed(unauthorized(url, token)));
        }
        if r.status == 404 && session.id.is_some() {
            self.invalidate(&session).await;
            return Err(McpError::SessionGone);
        }
        if !(200..300).contains(&r.status) {
            return Err(McpError::failed(format!("{method} が HTTP {} で失敗 ({}): {}", r.status, redact_url(url), snippet(&r.body))));
        }
        pick_response(&parse_messages(&r.content_type, &r.body), id)
    }

    /// One JSON-RPC request; a lost session is re-established once.
    async fn request(
        &self,
        url: &str,
        token: Option<&str>,
        method: &str,
        params: &Value,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        match self.request_once(url, token, method, params, timeout).await {
            Err(McpError::SessionGone) => self.request_once(url, token, method, params, timeout).await,
            other => other,
        }
    }

    fn record<T>(&self, r: Result<T, McpError>) -> Result<T, String> {
        let mut last = self.last_error.lock().unwrap();
        match r {
            Ok(v) => {
                *last = None;
                Ok(v)
            }
            Err(e) => {
                let m = e.message();
                *last = Some(m.clone());
                Err(m)
            }
        }
    }

    /// `tools/call`. Returns the MCP tool result (`content`, `isError`, ...) as is; a result with
    /// `isError: true` becomes an `Err` carrying the tool's text.
    pub async fn call_tool(
        &self,
        url: &str,
        token: Option<&str>,
        name: &str,
        arguments: Option<Value>,
    ) -> Result<Value, String> {
        let params = json!({ "name": name, "arguments": arguments.unwrap_or_else(|| json!({})) });
        let r = self.request(url, token, "tools/call", &params, CALL_TIMEOUT).await;
        let result = self.record(r).map_err(|e| format!("{name}: {e}"))?;
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            let text = tool_text(&result);
            let msg = format!("{name} が失敗: {}", if text.is_empty() { "(no message)" } else { &text });
            log::warn!("center MCP tools/call {name}: tool error: {}", clip_body(&text));
            *self.last_error.lock().unwrap() = Some(msg.clone());
            return Err(msg);
        }
        Ok(result)
    }

    /// `ping` against `url` (re-establishing the session if needed): whether the center answers.
    pub async fn probe(&self, url: &str, token: Option<&str>) -> Result<(), String> {
        let r = self.request(url, token, "ping", &json!({}), SHORT_TIMEOUT).await.map(|_| ());
        self.record(r)
    }

    fn last_error(&self) -> Option<String> {
        self.last_error.lock().unwrap().clone()
    }
}

/// Phrased for the user: the center refused our credentials (HTTP 401).
fn unauthorized(url: &str, token: Option<&str>) -> String {
    match token {
        Some(_) => format!("{url} が token を受け付けない (HTTP 401)。token が違う可能性がある"),
        None => format!("{url} は token が必要 (HTTP 401)。接続設定に Authorization が無い"),
    }
}

fn snippet(body: &str) -> String {
    let t: String = body.chars().take(200).collect();
    if t.is_empty() { "(empty body)".to_string() } else { t }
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

/// Call a center tool by name. Returns the MCP tool result as is (`{content: [...], isError?}`).
#[tauri::command]
pub async fn center_call(
    app: tauri::AppHandle,
    name: String,
    arguments: Option<Value>,
) -> CmdResult<Value> {
    let t = target(&app)?;
    app.state::<CenterClient>()
        .call_tool(&t.url, t.token.as_deref(), &name, arguments)
        .await
        .map_err(CommandError::Other)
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

/// Which center the desktop talks to now (own sidecar / pasted remote). Err: no target.
pub(crate) fn current_source(app: &tauri::AppHandle) -> CmdResult<TargetSource> {
    select_target(&load_settings(app)?).map(|t| t.source).ok_or_else(|| CommandError::other(NO_TARGET))
}

/// What `center_connection` says about `t`: the MCP ping, and then a GraphQL document through the same code that carries the
/// screens' data. A center that answers the ping but not GraphQL is not "connected": the screens would show no data.
pub(crate) async fn connection_of(mcp: &CenterClient, graphql: &reqwest::Client, t: Target) -> CenterConnection {
    let mut connected = mcp.probe(&t.url, t.token.as_deref()).await.is_ok();
    let mut last_error = mcp.last_error();
    if connected {
        let checked = match graphql_target_of(&t) {
            Ok(g) => crate::center_graphql::probe(graphql, &g).await,
            Err(e) => Err(e),
        };
        if let Err(e) = checked {
            log::warn!("center graphql probe: {e}");
            connected = false;
            last_error = Some(format!("MCP は応答するが、画面のデータ取得 (GraphQL) に失敗: {e}"));
        }
    }
    CenterConnection { url: Some(t.url), source: Some(t.source), connected, last_error }
}

/// Where the desktop is connecting to and whether the center answers right now (MCP and GraphQL).
#[tauri::command]
pub async fn center_connection(app: tauri::AppHandle) -> CmdResult<CenterConnection> {
    let Ok(t) = target(&app) else {
        return Ok(CenterConnection {
            url: None,
            source: None,
            connected: false,
            last_error: Some(NO_TARGET.to_string()),
        });
    };
    let graphql = app.state::<crate::center_graphql::GraphqlFetches>().client.clone();
    let mut conn = connection_of(&app.state::<CenterClient>(), &graphql, t.clone()).await;
    if !conn.connected {
        // A center that takes a key and refuses us: ask for the key (first connection, design 2.4) and look again.
        match crate::center_key::recover(&app, &graphql, &t).await {
            Ok(true) => conn = connection_of(&app.state::<CenterClient>(), &graphql, target(&app)?).await,
            Ok(false) => {}
            Err(e) => conn.last_error = Some(e),
        }
    }
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;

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
        let t = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok".into()), source: TargetSource::Sidecar };
        let g = graphql_target_of(&t).unwrap();
        assert_eq!(g.url, "http://127.0.0.1:7920/graphql");
        assert_eq!(g.headers.get("authorization").map(String::as_str), Some("Bearer tok"));
        let none = Target { token: None, ..t };
        assert!(graphql_target_of(&none).unwrap().headers.is_empty());
    }

    #[test]
    fn graphql_target_debug_does_not_show_the_header_values() {
        let t = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok-SECRET".into()), source: TargetSource::Sidecar };
        let shown = format!("{:?}", graphql_target_of(&t).unwrap());
        assert!(!shown.contains("tok-SECRET") && !shown.contains("Bearer"), "{shown}");
        assert!(shown.contains("authorization") && shown.contains("/graphql"), "{shown}");
    }

    #[test]
    fn graphql_target_carries_the_launcher_key_only_for_the_own_sidecar() {
        let _g = LAUNCHER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let own = Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("tok".into()), source: TargetSource::Sidecar };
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
            Target { url: "http://127.0.0.1:7920/mcp".into(), token: Some("sidecar-token-123".into()), source: TargetSource::Sidecar }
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
            server: Some(CenterServer { host: host.into(), port }),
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

    // -- body parsing ----------------------------------------------------------------

    #[test]
    fn parses_sse_and_json_bodies() {
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":3,\"result\":{\"ok\":1}}\n\n";
        let m = parse_messages("text/event-stream", sse);
        assert_eq!(pick_response(&m, 3).unwrap(), json!({"ok": 1}));
        let m = parse_messages("application/json", r#"{"jsonrpc":"2.0","id":4,"result":{}}"#);
        assert_eq!(pick_response(&m, 4).unwrap(), json!({}));
        assert!(pick_response(&m, 5).is_err());
    }

    #[test]
    fn json_rpc_error_is_reported() {
        let m = parse_messages("application/json", r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad"}}"#);
        assert_eq!(pick_response(&m, 1), Err(McpError::failed("MCP error -32602: bad")));
    }

    // -- mock center -----------------------------------------------------------------

    struct MockReq {
        path: String,
        headers: HashMap<String, String>,
        body: Value,
    }

    /// Behaves like the center's Streamable HTTP endpoint: initialize issues a session id, other
    /// requests need a known one (404 otherwise), tools/call answers over SSE.
    #[derive(Default)]
    struct MockState {
        /// When set, every request must carry `Authorization: Bearer <this>` (401 otherwise).
        required_token: Option<String>,
        /// What `POST /graphql` answers (status, body). None: the center has no GraphQL endpoint (404).
        graphql: Option<(u16, String)>,
        sessions: HashSet<String>,
        issued: u32,
        log: Vec<MockReq>,
    }

    struct Mock {
        url: String,
        state: Arc<Mutex<MockState>>,
    }

    impl Mock {
        fn start() -> Self {
            Self::start_with(None)
        }

        fn start_with(token: Option<&str>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/mcp", listener.local_addr().unwrap());
            let state = Arc::new(Mutex::new(MockState {
                required_token: token.map(str::to_string),
                graphql: Some((200, r#"{"data":{"centerInfo":{"launcher":false}}}"#.to_string())),
                ..MockState::default()
            }));
            let st = state.clone();
            std::thread::spawn(move || {
                for conn in listener.incoming() {
                    let Ok(conn) = conn else { break };
                    let st = st.clone();
                    std::thread::spawn(move || serve(conn, &st));
                }
            });
            Mock { url, state }
        }

        /// The center restarted: every session id is forgotten.
        fn restart(&self) {
            self.state.lock().unwrap().sessions.clear();
        }

        fn methods(&self) -> Vec<String> {
            self.state
                .lock()
                .unwrap()
                .log
                .iter()
                .map(|r| r.body["method"].as_str().unwrap_or("").to_string())
                .collect()
        }

        fn count(&self, method: &str) -> usize {
            self.methods().iter().filter(|m| *m == method).count()
        }
    }

    fn read_request(conn: &mut TcpStream) -> Option<MockReq> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let head_end = loop {
            let n = conn.read(&mut chunk).ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break p + 4;
            }
        };
        let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
        let path = head.lines().next()?.split_whitespace().nth(1)?.to_string();
        let headers: HashMap<String, String> = head
            .lines()
            .skip(1)
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
            .collect();
        let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        while buf.len() < head_end + len {
            let n = conn.read(&mut chunk).ok()?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        let body = serde_json::from_slice(&buf[head_end..head_end + len]).unwrap_or(Value::Null);
        Some(MockReq { path, headers, body })
    }

    fn respond(conn: &mut TcpStream, status: u16, headers: &[(&str, String)], body: &str) {
        let mut out = format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n", body.len());
        for (k, v) in headers {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str("\r\n");
        out.push_str(body);
        let _ = conn.write_all(out.as_bytes());
    }

    fn serve(mut conn: TcpStream, state: &Mutex<MockState>) {
        let Some(req) = read_request(&mut conn) else { return };
        let method = req.body["method"].as_str().unwrap_or("").to_string();
        let id = req.body["id"].clone();
        let sid = req.headers.get(SESSION_HEADER).cloned();
        let mut g = state.lock().unwrap();
        let authorized = match &g.required_token {
            Some(t) => req.headers.get("authorization").map(String::as_str) == Some(format!("Bearer {t}").as_str()),
            None => true,
        };
        if !authorized {
            g.log.push(req);
            drop(g);
            respond(&mut conn, 401, &[("www-authenticate", "Bearer".into())], "unauthorized");
            return;
        }
        if req.path == "/graphql" {
            let answer = g.graphql.clone();
            g.log.push(req);
            drop(g);
            match answer {
                Some((status, body)) => respond(&mut conn, status, &[("content-type", "application/json".into())], &body),
                None => respond(&mut conn, 404, &[], "Not Found"),
            }
            return;
        }
        let known = sid.as_ref().is_some_and(|s| g.sessions.contains(s));
        let params = req.body["params"].clone();
        g.log.push(req);
        let rpc = |result: Value| json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string();
        if method == "initialize" {
            g.issued += 1;
            let new = format!("s{}", g.issued);
            g.sessions.insert(new.clone());
            let body = rpc(json!({"protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "serverInfo": {"name": "mock", "version": "0"}}));
            drop(g);
            respond(&mut conn, 200, &[("content-type", "application/json".into()), (SESSION_HEADER, new)], &body);
            return;
        }
        if !known {
            drop(g);
            respond(&mut conn, 404, &[("content-type", "application/json".into())], r#"{"jsonrpc":"2.0","error":{"code":-32000,"message":"session が存在しない"},"id":null}"#);
            return;
        }
        drop(g);
        match method.as_str() {
            "notifications/initialized" => respond(&mut conn, 202, &[], ""),
            "ping" => respond(&mut conn, 200, &[("content-type", "application/json".into())], &rpc(json!({}))),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or("");
                let result = if name == "boom" {
                    json!({"content": [{"type": "text", "text": "{\"error\":\"kaboom\"}"}], "isError": true})
                } else {
                    json!({"content": [{"type": "text", "text": format!("{{\"tool\":\"{name}\",\"args\":{}}}", params["arguments"])}]})
                };
                let sse = format!("event: message\ndata: {}\n\n", rpc(result));
                respond(&mut conn, 200, &[("content-type", "text/event-stream".into())], &sse);
            }
            _ => respond(&mut conn, 400, &[], "unknown"),
        }
    }

    // -- client behaviour ------------------------------------------------------------

    #[tokio::test]
    async fn initialize_then_tools_call_returns_result_as_is() {
        let mock = Mock::start();
        let client = CenterClient::default();
        let r = client.call_tool(&mock.url, None, "rc_list", Some(json!({"project": "p"}))).await.unwrap();
        assert_eq!(r["content"][0]["text"], r#"{"tool":"rc_list","args":{"project":"p"}}"#);
        assert_eq!(mock.methods(), ["initialize", "notifications/initialized", "tools/call"]);
        let g = mock.state.lock().unwrap();
        assert_eq!(g.log[1].headers.get(SESSION_HEADER).map(String::as_str), Some("s1"));
        assert_eq!(g.log[2].headers.get(SESSION_HEADER).map(String::as_str), Some("s1"));
        assert_eq!(g.log[2].headers.get("mcp-protocol-version").map(String::as_str), Some(PROTOCOL_VERSION));
        assert!(g.log[2].headers["accept"].contains("text/event-stream"));
    }

    #[tokio::test]
    async fn session_is_reused_across_calls() {
        let mock = Mock::start();
        let client = CenterClient::default();
        client.call_tool(&mock.url, None, "rc_list", None).await.unwrap();
        client.call_tool(&mock.url, None, "server_list", None).await.unwrap();
        assert_eq!(mock.count("initialize"), 1);
        assert_eq!(mock.count("tools/call"), 2);
        // no arguments are sent as an empty object
        assert_eq!(mock.state.lock().unwrap().log.last().unwrap().body["params"]["arguments"], json!({}));
    }

    #[tokio::test]
    async fn lost_session_is_reestablished_on_the_next_call() {
        let mock = Mock::start();
        let client = CenterClient::default();
        client.call_tool(&mock.url, None, "rc_list", None).await.unwrap();
        mock.restart();
        let r = client.call_tool(&mock.url, None, "rc_list", None).await.unwrap();
        assert_eq!(r["content"][0]["text"], r#"{"tool":"rc_list","args":{}}"#);
        assert_eq!(mock.count("initialize"), 2);
        // the failed attempt, then the retry on the new session
        assert_eq!(mock.count("tools/call"), 3);
        // and the new session is kept
        client.call_tool(&mock.url, None, "rc_list", None).await.unwrap();
        assert_eq!(mock.count("initialize"), 2);
    }

    #[tokio::test]
    async fn changing_the_url_opens_a_new_session() {
        let (a, b) = (Mock::start(), Mock::start());
        let client = CenterClient::default();
        client.call_tool(&a.url, None, "rc_list", None).await.unwrap();
        client.call_tool(&b.url, None, "rc_list", None).await.unwrap();
        client.call_tool(&a.url, None, "rc_list", None).await.unwrap();
        assert_eq!((a.count("initialize"), b.count("initialize")), (2, 1));
    }

    #[tokio::test]
    async fn tool_error_result_becomes_an_error_with_its_text() {
        let mock = Mock::start();
        let client = CenterClient::default();
        let e = client.call_tool(&mock.url, None, "boom", None).await.unwrap_err();
        assert!(e.contains("boom") && e.contains("kaboom"), "{e}");
        assert_eq!(client.last_error(), Some(e));
    }

    #[tokio::test]
    async fn unreachable_center_is_an_error_and_probe_recovers() {
        let dead = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}/mcp", l.local_addr().unwrap())
        };
        let client = CenterClient::default();
        let e = client.call_tool(&dead, None, "rc_list", None).await.unwrap_err();
        assert!(e.contains("接続できない"), "{e}");
        assert!(client.probe(&dead, None).await.is_err());
        assert!(client.last_error().is_some());
        let mock = Mock::start();
        client.probe(&mock.url, None).await.unwrap();
        assert_eq!(client.last_error(), None);
    }

    // -- the connection shown: the ping and GraphQL both have to answer ----------------

    fn target_of(mock: &Mock) -> Target {
        Target { url: mock.url.clone(), token: None, source: TargetSource::Remote }
    }

    #[tokio::test]
    async fn connected_when_the_ping_and_graphql_both_answer() {
        let mock = Mock::start();
        let c = connection_of(&CenterClient::default(), &crate::center_graphql::build_client(), target_of(&mock)).await;
        assert!(c.connected, "{:?}", c.last_error);
        assert_eq!(c.last_error, None);
        assert_eq!(c.source, Some(TargetSource::Remote));
        let g = mock.state.lock().unwrap();
        assert_eq!(g.log.iter().filter(|r| r.path == "/graphql").count(), 1);
    }

    #[tokio::test]
    async fn not_connected_when_the_ping_answers_but_graphql_fails() {
        for (graphql, expect) in [
            (Some((500, "boom".to_string())), "500"),
            (Some((401, "unauthorized".to_string())), "401"),
            (Some((200, r#"{"errors":[{"message":"guard said no"}]}"#.to_string())), "guard said no"),
            (None, "404"),
        ] {
            let mock = Mock::start();
            mock.state.lock().unwrap().graphql = graphql;
            let mcp = CenterClient::default();
            let c = connection_of(&mcp, &crate::center_graphql::build_client(), target_of(&mock)).await;
            assert!(!c.connected, "{expect}");
            let e = c.last_error.unwrap();
            assert!(e.contains("GraphQL") && e.contains(expect), "{e}");
            // the ping itself was fine: the url and source are still shown
            assert_eq!(c.url.as_deref(), Some(mock.url.as_str()));
        }
    }

    #[tokio::test]
    async fn not_connected_and_graphql_not_asked_when_the_ping_fails() {
        let dead = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}/mcp", l.local_addr().unwrap())
        };
        let t = Target { url: dead, token: None, source: TargetSource::Remote };
        let c = connection_of(&CenterClient::default(), &crate::center_graphql::build_client(), t).await;
        assert!(!c.connected);
        assert!(c.last_error.unwrap().contains("接続できない"));
    }

    #[tokio::test]
    async fn probe_after_center_restart_reconnects() {
        let mock = Mock::start();
        let client = CenterClient::default();
        client.probe(&mock.url, None).await.unwrap();
        mock.restart();
        client.probe(&mock.url, None).await.unwrap();
        assert_eq!(mock.count("initialize"), 2);
    }

    #[tokio::test]
    async fn every_request_carries_the_bearer_token() {
        let mock = Mock::start_with(Some("tok-abcdefghij"));
        let client = CenterClient::default();
        client.call_tool(&mock.url, Some("tok-abcdefghij"), "rc_list", None).await.unwrap();
        let g = mock.state.lock().unwrap();
        let methods: Vec<_> = g.log.iter().map(|r| r.body["method"].as_str().unwrap_or("")).collect();
        assert_eq!(methods, ["initialize", "notifications/initialized", "tools/call"]);
        for r in &g.log {
            assert_eq!(r.headers.get("authorization").map(String::as_str), Some("Bearer tok-abcdefghij"));
        }
    }

    #[tokio::test]
    async fn only_the_own_sidecar_gets_the_launcher_key() {
        let _g = LAUNCHER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let own = Mock::start();
        let other = Mock::start();
        set_launcher_url(Some(own.url.clone()));
        let client = CenterClient::default();
        client.call_tool(&own.url, None, "center_settings_get", None).await.unwrap();
        let client2 = CenterClient::default();
        client2.call_tool(&other.url, None, "center_settings_get", None).await.unwrap();
        set_launcher_url(None);
        let key = launcher_key();
        assert!(key.len() >= 16);
        for r in &own.state.lock().unwrap().log {
            assert_eq!(r.headers.get(LAUNCHER_HEADER).map(String::as_str), Some(key));
        }
        for r in &other.state.lock().unwrap().log {
            assert_eq!(r.headers.get(LAUNCHER_HEADER), None);
        }
        assert_eq!(launcher_for(&own.url), None, "cleared when the sidecar stops");
    }

    #[tokio::test]
    async fn wrong_or_missing_token_is_a_readable_401() {
        let mock = Mock::start_with(Some("tok-abcdefghij"));
        let client = CenterClient::default();
        let e = client.call_tool(&mock.url, Some("wrong-token-xyz"), "rc_list", None).await.unwrap_err();
        assert!(e.contains("401") && e.contains("token が違う"), "{e}");
        let e = client.call_tool(&mock.url, None, "rc_list", None).await.unwrap_err();
        assert!(e.contains("401") && e.contains("token が必要"), "{e}");
        assert!(client.probe(&mock.url, None).await.is_err());
        assert!(client.last_error().unwrap().contains("401"));
        // the right token still works afterwards
        client.probe(&mock.url, Some("tok-abcdefghij")).await.unwrap();
        assert_eq!(client.last_error(), None);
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

    #[test]
    fn redact_url_drops_credentials_and_query() {
        assert_eq!(redact_url("http://u:p@h:1/mcp?token=secret#f"), "http://h:1/mcp");
        assert_eq!(redact_url("http://h:1//mcp"), "http://h:1//mcp");
        assert_eq!(redact_url("not a url?token=secret"), "not a url");
    }

    #[tokio::test]
    async fn http_error_message_names_the_url_without_secrets() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for conn in listener.incoming() {
                let Ok(mut conn) = conn else { break };
                let _ = read_request(&mut conn);
                respond(&mut conn, 404, &[("content-type", "application/json".into())], r#"{"error":"not found"}"#);
            }
        });
        let url = format!("http://user:pw@{addr}//mcp?token=secret-q");
        let client = CenterClient::default();
        let e = client.call_tool(&url, Some("bearer-secret-zzz"), "rc_list", None).await.unwrap_err();
        assert!(e.contains("HTTP 404") && e.contains(&format!("http://{addr}//mcp")) && e.contains("not found"), "{e}");
        for secret in ["secret-q", "pw@", "bearer-secret-zzz"] {
            assert!(!e.contains(secret), "{secret} in {e}");
        }
    }

    #[tokio::test]
    async fn changing_the_token_opens_a_new_session() {
        let mock = Mock::start();
        let client = CenterClient::default();
        client.call_tool(&mock.url, Some("first-token-123"), "rc_list", None).await.unwrap();
        client.call_tool(&mock.url, Some("first-token-123"), "rc_list", None).await.unwrap();
        assert_eq!(mock.count("initialize"), 1);
        client.call_tool(&mock.url, Some("second-token-45"), "rc_list", None).await.unwrap();
        assert_eq!(mock.count("initialize"), 2);
    }

    /// Against a real center: `BANTOU_CENTER_URL=http://127.0.0.1:<port>/mcp BANTOU_CENTER_TOKEN=<token> cargo test live_center -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn live_center() {
        let url = std::env::var("BANTOU_CENTER_URL").expect("BANTOU_CENTER_URL");
        let token = std::env::var("BANTOU_CENTER_TOKEN").ok();
        let token = token.as_deref();
        let client = CenterClient::default();
        client.probe(&url, token).await.unwrap();
        let r = client.call_tool(&url, token, "rc_list", None).await.unwrap();
        println!("rc_list: {}", tool_text(&r));
        let r = client.call_tool(&url, token, "server_list", None).await.unwrap();
        println!("server_list: {}", tool_text(&r));
        let e = client.call_tool(&url, token, "rc_status", Some(json!({"project": "nope"}))).await.unwrap_err();
        println!("rc_status(nope): {e}");
    }
}
