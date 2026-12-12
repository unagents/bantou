//! The webview's GraphQL requests, made here (`packages/ui/api/channel-fetch.ts` is the other end).
//!
//! The page is `tauri://localhost`; WKWebView (macOS) does not let such a page `fetch` a plain `http://` URL that is not
//! loopback (mixed content), so a remote center on a LAN / tailnet address was unreachable from the webview even though
//! the Rust side (the MCP calls) reached it. Here the request is made with `reqwest`, which has no such rule.
//!
//! The webview hands over only the request body and `Accept`. The URL (`<origin of the center in use>/graphql`), the
//! Bearer and the launcher key are the Rust side's own (`center_mcp::graphql_target_of`, chosen on every call from the
//! stored settings), so this is not a proxy for any URL and the center sees the same requests as before. The answer
//! comes back through a `Channel`: `head`, `chunk`s (a subscription's SSE is a long answer), then `end`.

use crate::center_mcp::{graphql_target_of, target, GraphqlTarget};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::Manager;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// The whole probe (`center_connection`): connect, send, read.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
/// The smallest document the screens already send (`Q_CENTER_LAUNCHER` in `packages/ui/api/graphql-docs.ts`): any client may ask it.
const PROBE_QUERY: &str = "query CenterLauncher { centerInfo { launcher } }";

/// One step of an answer, in the order sent: `Head`, any number of `Chunk`, then `End` (`Failed` ends it at any point).
/// Mirror of `GraphqlFetchEvent` in `packages/desktop/src/tauri/transport.ts`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum FetchEvent {
    Head { status: u16, content_type: String },
    Chunk { text: String },
    End,
    Failed { message: String },
}

/// Bytes to text without cutting a multi-byte character in two: a chunk may end inside one, the rest comes with the next.
#[derive(Default)]
struct Utf8Chunker {
    pending: Vec<u8>,
}

impl Utf8Chunker {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(s) => {
                    out.push_str(s);
                    self.pending.clear();
                    return out;
                }
                Err(e) => {
                    let valid = e.valid_up_to();
                    out.push_str(&String::from_utf8_lossy(&self.pending[..valid]));
                    match e.error_len() {
                        // The end is an unfinished character: keep it for the next chunk.
                        None => {
                            self.pending.drain(..valid);
                            return out;
                        }
                        Some(bad) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid + bad);
                        }
                    }
                }
            }
        }
    }

    /// The stream ended: what is left cannot be completed any more.
    fn finish(&mut self) -> String {
        let rest = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        rest
    }
}

/// Only these two answer types are asked by the client; anything else becomes JSON.
fn accept_of(accept: &str) -> &'static str {
    if accept.contains("text/event-stream") { "text/event-stream" } else { "application/json" }
}

/// Marker the desktop UI looks for (`src/utils/localNetwork.ts`): the connection failed with EHOSTUNREACH,
/// which is how macOS refuses LAN connections of an app without the Local Network privilege.
const LAN_UNREACHABLE_MARK: &str = "[EHOSTUNREACH]";

/// Text of `e` and all its sources. reqwest's own `Display` stops at "error sending request",
/// hiding the OS error underneath (e.g. "No route to host (os error 65)").
fn error_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut cur = e.source();
    while let Some(s) = cur {
        out.push_str(": ");
        out.push_str(&s.to_string());
        cur = s.source();
    }
    out
}

/// True when some error in the chain of `e` is EHOSTUNREACH: as an OS error code (65 on macOS, 113 on Linux)
/// or, when the io::Error is not reachable by downcast, by its text.
fn is_host_unreachable(e: &(dyn std::error::Error + 'static)) -> bool {
    let mut cur = Some(e);
    while let Some(s) = cur {
        if let Some(io) = s.downcast_ref::<std::io::Error>() {
            if matches!(io.raw_os_error(), Some(65) | Some(113)) {
                return true;
            }
        }
        let text = s.to_string();
        if text.contains("No route to host") || text.contains("os error 65") || text.contains("os error 113") {
            return true;
        }
        cur = s.source();
    }
    false
}

/// What a failed connection to `url` reports: the whole error chain, plus `LAN_UNREACHABLE_MARK` on EHOSTUNREACH.
fn connect_error_message(url: &str, e: &(dyn std::error::Error + 'static)) -> String {
    let mut msg = format!("{url} に接続できない: {}", error_chain(e));
    if is_host_unreachable(e) {
        msg.push(' ');
        msg.push_str(LAN_UNREACHABLE_MARK);
    }
    msg
}

/// POST `body` to the GraphQL endpoint `g` and report the answer to `emit` (it returns false to stop: nobody listens any more).
/// Redirects are not followed: an expired Access session answers with one, and the client shows it as "login needed".
async fn fetch_graphql(client: &reqwest::Client, g: &GraphqlTarget, body: String, accept: &str, emit: &mut impl FnMut(FetchEvent) -> bool) {
    let mut req = client
        .post(&g.url)
        .header("content-type", "application/json")
        .header("accept", accept_of(accept))
        .body(body);
    for (k, v) in &g.headers {
        req = req.header(k, v);
    }
    let mut resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            let msg = connect_error_message(&g.url, &e.without_url());
            log::warn!("center graphql: {msg}");
            emit(FetchEvent::Failed { message: msg });
            return;
        }
    };
    let content_type = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    if !emit(FetchEvent::Head { status: resp.status().as_u16(), content_type }) {
        return;
    }
    let mut chunker = Utf8Chunker::default();
    loop {
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                let text = chunker.push(&bytes);
                if !text.is_empty() && !emit(FetchEvent::Chunk { text }) {
                    return;
                }
            }
            Ok(None) => break,
            Err(e) => {
                emit(FetchEvent::Failed { message: format!("応答の読み取りに失敗: {}", e.without_url()) });
                return;
            }
        }
    }
    let rest = chunker.finish();
    if !rest.is_empty() && !emit(FetchEvent::Chunk { text: rest }) {
        return;
    }
    emit(FetchEvent::End);
}

/// Whether the center answers a GraphQL document now (what the screens' data comes through). Err: the reason, phrased for the user.
pub(crate) async fn probe(client: &reqwest::Client, g: &GraphqlTarget) -> Result<(), String> {
    let body = json!({ "query": PROBE_QUERY, "variables": {} }).to_string();
    let (mut status, mut text, mut failed) = (0u16, String::new(), None::<String>);
    let finished = {
        let mut on_event = |e: FetchEvent| {
            match e {
                FetchEvent::Head { status: s, .. } => status = s,
                FetchEvent::Chunk { text: t } => text.push_str(&t),
                FetchEvent::Failed { message } => failed = Some(message),
                FetchEvent::End => {}
            }
            true
        };
        tokio::time::timeout(PROBE_TIMEOUT, fetch_graphql(client, g, body, "application/json", &mut on_event)).await
    };
    finished.map_err(|_| format!("{} が応答しない (timeout)", g.url))?;
    if let Some(m) = failed {
        return Err(m);
    }
    let json: Option<Value> = serde_json::from_str(&text).ok();
    let first_error = json.as_ref().and_then(|j| j["errors"][0]["message"].as_str()).map(str::to_string);
    if (300..400).contains(&status) {
        return Err(format!("ログインが必要 (HTTP {status})"));
    }
    if let Some(m) = first_error {
        return Err(format!("{m} (HTTP {status})"));
    }
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}"));
    }
    match json {
        Some(j) if !j["data"].is_null() => Ok(()),
        _ => Err(format!("応答が GraphQL の JSON でない (HTTP {status})")),
    }
}

/// The requests in flight, so one can be stopped. The webview numbers its requests itself (a counter per page that starts
/// again at 1 on a reload), and each window is a page of its own, so an id means something only together with
/// the label of the webview that sent it: the key is `(label, id)`.
#[derive(Default)]
struct Tasks {
    map: HashMap<(String, u64), (u64, tauri::async_runtime::JoinHandle<()>)>,
    /// Told to each registration, so a task that ends removes its own entry and not a later one that took its key.
    seq: u64,
}

impl Tasks {
    fn next_seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    /// An entry with the same key is a request of a page that has been reloaded: nobody can ask for it any more, stop it.
    fn insert(&mut self, label: &str, id: u64, seq: u64, task: tauri::async_runtime::JoinHandle<()>) {
        if let Some((_, old)) = self.map.insert((label.to_string(), id), (seq, task)) {
            old.abort();
        }
    }

    fn cancel(&mut self, label: &str, id: u64) {
        if let Some((_, task)) = self.map.remove(&(label.to_string(), id)) {
            task.abort();
        }
    }

    /// The request ended by itself. Only the registration `seq` is removed.
    fn finish(&mut self, label: &str, id: u64, seq: u64) {
        let key = (label.to_string(), id);
        if self.map.get(&key).is_some_and(|(s, _)| *s == seq) {
            self.map.remove(&key);
        }
    }

    fn abort_window(&mut self, label: &str) {
        self.map.retain(|(l, _), (_, task)| {
            let keep = l != label;
            if !keep {
                task.abort();
            }
            keep
        });
    }
}

/// The client of every GraphQL request (no redirect following) and the requests in flight.
pub struct GraphqlFetches {
    pub(crate) client: reqwest::Client,
    tasks: Mutex<Tasks>,
}

impl Default for GraphqlFetches {
    fn default() -> Self {
        Self { client: build_client(), tasks: Mutex::new(Tasks::default()) }
    }
}

impl GraphqlFetches {
    fn tasks(&self) -> std::sync::MutexGuard<'_, Tasks> {
        self.tasks.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Stop every request of the webview `label` (its page is loading again, or its window is gone).
    pub(crate) fn abort_window(&self, label: &str) {
        self.tasks().abort_window(label);
    }
}

pub(crate) fn build_client() -> reqwest::Client {
    crate::ensure_crypto_provider();
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("reqwest client")
}

async fn run(app: &tauri::AppHandle, client: &reqwest::Client, body: String, accept: String, channel: &Channel<FetchEvent>) {
    let mut t = target(app).map_err(|e| e.to_string());
    // A server center before its first connection: no key yet. Ask for it first (design 2.4); a refusal shows in `center_connection`.
    if let Ok(first) = &t {
        if first.token.is_none() && matches!(crate::center_key::recover(app, client, first, false).await, Ok(true)) {
            t = target(app).map_err(|e| e.to_string());
        }
    }
    let t = match t {
        Ok(t) => t,
        Err(message) => {
            let _ = channel.send(FetchEvent::Failed { message });
            return;
        }
    };
    let g = match graphql_target_of(&t) {
        Ok(g) => g,
        Err(message) => {
            let _ = channel.send(FetchEvent::Failed { message });
            return;
        }
    };
    let may_renew = crate::center_key::applies(&t, crate::center::attached());
    let renew = || async {
        match crate::center_key::recover(app, client, &t, false).await {
            Ok(true) => target(app).ok().and_then(|t| graphql_target_of(&t).ok()),
            _ => None,
        }
    };
    fetch_with_renewal(client, &g, body, &accept, may_renew, renew, &mut |e| channel.send(e).is_ok()).await;
}

/// `fetch_graphql`, and for a center that takes a key (`may_renew`) one new try after a 401: the refused answer is held
/// back, `renew` asks for a key, and with a new one (Some: where to send now) the request is sent again once — that
/// answer goes to `emit` whatever it is. No new key (refused, held back after a refusal): nothing is sent again and the
/// held-back 401 goes to `emit` as it came.
async fn fetch_with_renewal<F, Fut>(
    client: &reqwest::Client,
    g: &GraphqlTarget,
    body: String,
    accept: &str,
    may_renew: bool,
    renew: F,
    emit: &mut impl FnMut(FetchEvent) -> bool,
) where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Option<GraphqlTarget>>,
{
    if !may_renew {
        return fetch_graphql(client, g, body, accept, emit).await;
    }
    let mut held: Vec<FetchEvent> = Vec::new();
    let mut refused = false;
    let mut first_event = true;
    fetch_graphql(client, g, body.clone(), accept, &mut |e| {
        if first_event {
            first_event = false;
            refused = matches!(e, FetchEvent::Head { status: 401, .. });
        }
        if refused {
            held.push(e);
            return true;
        }
        emit(e)
    })
    .await;
    if !refused {
        return;
    }
    match renew().await {
        Some(again) => fetch_graphql(client, &again, body, accept, emit).await,
        None => {
            for e in held {
                if !emit(e) {
                    return;
                }
            }
        }
    }
}

/// Send one GraphQL document to the center in use. The answer arrives on `on_event`; the command itself returns at once.
/// `id` is chosen by the webview (per page), to stop the request with `center_graphql_cancel`.
#[tauri::command]
pub fn center_graphql_fetch(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    fetches: tauri::State<'_, GraphqlFetches>,
    id: u64,
    body: String,
    accept: String,
    on_event: Channel<FetchEvent>,
) {
    let client = fetches.client.clone();
    let label = webview.label().to_string();
    // Held until the task is registered: a task that ends at once must find its entry to remove.
    let mut tasks = fetches.tasks();
    let seq = tasks.next_seq();
    let task_label = label.clone();
    let task = tauri::async_runtime::spawn(async move {
        run(&app, &client, body, accept, &on_event).await;
        let fetches = app.state::<GraphqlFetches>();
        fetches.tasks().finish(&task_label, id, seq);
    });
    tasks.insert(&label, id, seq, task);
}

/// Stop request `id` of the calling webview (its connection is closed). Nothing happens for one that has finished.
#[tauri::command]
pub fn center_graphql_cancel(webview: tauri::Webview, fetches: tauri::State<'_, GraphqlFetches>, id: u64) {
    fetches.tasks().cancel(webview.label(), id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::center_mcp::{Target, TargetSource, LAUNCHER_HEADER};

    /// An error whose only source is `inner`, like reqwest's error over hyper's over the OS error.
    #[derive(Debug)]
    struct Wrapped(&'static str, Box<dyn std::error::Error + Send + Sync + 'static>);
    impl std::fmt::Display for Wrapped {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str(self.0)
        }
    }
    impl std::error::Error for Wrapped {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(self.1.as_ref())
        }
    }

    #[test]
    fn connect_error_marks_ehostunreach_in_the_source_chain() {
        for code in [65, 113] {
            let os = std::io::Error::from_raw_os_error(code);
            let e = Wrapped("error sending request", Box::new(Wrapped("client error (Connect)", Box::new(os))));
            let msg = connect_error_message("http://center.invalid/graphql", &e);
            assert!(msg.ends_with(LAN_UNREACHABLE_MARK), "{msg}");
            assert!(msg.contains(&format!("os error {code}")), "{msg}");
        }
    }

    #[test]
    fn connect_error_without_ehostunreach_has_no_mark() {
        let os = std::io::Error::from_raw_os_error(111);
        let e = Wrapped("error sending request", Box::new(os));
        let msg = connect_error_message("http://center.invalid/graphql", &e);
        assert!(!msg.contains(LAN_UNREACHABLE_MARK), "{msg}");
        assert!(msg.contains("os error 111"), "{msg}");
    }
    use std::io::{Read, Write};
    use std::net::{IpAddr, TcpListener, TcpStream};
    use std::sync::Arc;

    // -- UTF-8 chunking --------------------------------------------------------------

    #[test]
    fn a_character_cut_between_chunks_is_not_broken() {
        let bytes = "あいう".as_bytes();
        let mut c = Utf8Chunker::default();
        let a = c.push(&bytes[..4]); // あ + the first byte of い
        let b = c.push(&bytes[4..7]); // the rest of い + the first byte of う
        let d = c.push(&bytes[7..]);
        assert_eq!((a.as_str(), b.as_str(), d.as_str()), ("あ", "い", "う"));
        assert_eq!(c.finish(), "");
    }

    #[test]
    fn an_invalid_byte_becomes_a_replacement_and_a_cut_end_is_flushed_lossy() {
        let mut c = Utf8Chunker::default();
        assert_eq!(c.push(b"a\xffb"), "a\u{FFFD}b");
        assert_eq!(c.push(&"あ".as_bytes()[..2]), "");
        assert_eq!(c.finish(), "\u{FFFD}");
    }

    #[test]
    fn events_serialize_with_the_names_the_webview_reads() {
        let head = serde_json::to_value(FetchEvent::Head { status: 200, content_type: "application/json".into() }).unwrap();
        assert_eq!(head, json!({"kind": "head", "status": 200, "contentType": "application/json"}));
        assert_eq!(serde_json::to_value(FetchEvent::Chunk { text: "x".into() }).unwrap(), json!({"kind": "chunk", "text": "x"}));
        assert_eq!(serde_json::to_value(FetchEvent::End).unwrap(), json!({"kind": "end"}));
        assert_eq!(serde_json::to_value(FetchEvent::Failed { message: "m".into() }).unwrap(), json!({"kind": "failed", "message": "m"}));
    }

    #[test]
    fn only_json_and_event_stream_are_asked_for() {
        assert_eq!(accept_of("text/event-stream"), "text/event-stream");
        assert_eq!(accept_of("application/json"), "application/json");
        assert_eq!(accept_of("*/*; x=y"), "application/json");
    }

    // -- a center that answers /graphql ----------------------------------------------

    #[derive(Clone, Debug)]
    struct Seen {
        path: String,
        headers: HashMap<String, String>,
        body: String,
    }

    /// Listens on every address (so a non-loopback one reaches it) and answers each request with `answer`.
    struct Center {
        port: u16,
        seen: Arc<Mutex<Vec<Seen>>>,
    }

    impl Center {
        fn start(answer: impl Fn(&mut TcpStream) + Send + Sync + 'static) -> Self {
            let listener = TcpListener::bind("0.0.0.0:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let (st, answer) = (seen.clone(), Arc::new(answer));
            std::thread::spawn(move || {
                for conn in listener.incoming() {
                    let Ok(mut conn) = conn else { break };
                    let (st, answer) = (st.clone(), answer.clone());
                    std::thread::spawn(move || {
                        if let Some(s) = read_request(&mut conn) {
                            st.lock().unwrap().push(s);
                            answer(&mut conn);
                        }
                    });
                }
            });
            Center { port, seen }
        }

        fn requests(&self) -> Vec<Seen> {
            self.seen.lock().unwrap().clone()
        }
    }

    fn read_request(conn: &mut TcpStream) -> Option<Seen> {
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
        Some(Seen { path, headers, body: String::from_utf8_lossy(&buf[head_end..head_end + len]).to_string() })
    }

    fn reply(conn: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &str) {
        let mut out = format!("HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n", body.len());
        for (k, v) in headers {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str("\r\n");
        out.push_str(body);
        let _ = conn.write_all(out.as_bytes());
    }

    /// This machine's address that is not loopback (the case of a remote center on a LAN / tailnet). None: the host has none.
    fn non_loopback_ip() -> Option<IpAddr> {
        if_addrs::get_if_addrs().ok()?.into_iter().map(|i| i.ip()).find(|ip| ip.is_ipv4() && !ip.is_loopback())
    }

    fn remote_target(ip: IpAddr, port: u16, token: Option<&str>) -> GraphqlTarget {
        let t = Target { url: format!("http://{ip}:{port}/mcp"), token: token.map(str::to_string), source: TargetSource::Remote, user_token: false };
        graphql_target_of(&t).unwrap()
    }

    async fn collect(g: &GraphqlTarget, body: &str, accept: &str) -> Vec<FetchEvent> {
        let mut events = Vec::new();
        fetch_graphql(&build_client(), g, body.to_string(), accept, &mut |e| {
            events.push(e);
            true
        })
        .await;
        events
    }

    // -- a refused key: one new try ---------------------------------------------------

    impl Center {
        /// Answers 401 to every request whose bearer is not `good`, and `{"data":…}` to the others.
        fn start_keyed(good: &'static str) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let st = seen.clone();
            std::thread::spawn(move || {
                for conn in listener.incoming() {
                    let Ok(mut conn) = conn else { break };
                    if let Some(s) = read_request(&mut conn) {
                        let ok = s.headers.get("authorization").map(String::as_str) == Some(&format!("Bearer {good}"));
                        st.lock().unwrap().push(s);
                        if ok {
                            reply(&mut conn, 200, &[("content-type", "application/json")], r#"{"data":{"x":1}}"#);
                        } else {
                            reply(&mut conn, 401, &[("content-type", "application/json"), ("www-authenticate", "Bearer")], r#"{"error":"unauthorized"}"#);
                        }
                    }
                }
            });
            Center { port, seen }
        }
    }

    fn keyed_target(port: u16, key: &str) -> GraphqlTarget {
        remote_target("127.0.0.1".parse().unwrap(), port, Some(key))
    }

    async fn collect_renewing(g: &GraphqlTarget, may_renew: bool, renewed: Option<GraphqlTarget>) -> (Vec<FetchEvent>, bool) {
        let mut events = Vec::new();
        let asked = std::cell::Cell::new(false);
        fetch_with_renewal(
            &build_client(),
            g,
            r#"{"query":"{x}"}"#.to_string(),
            "application/json",
            may_renew,
            || {
                asked.set(true);
                async move { renewed }
            },
            &mut |e| {
                events.push(e);
                true
            },
        )
        .await;
        (events, asked.get())
    }

    const REFUSED: &str = r#"{"error":"unauthorized"}"#;

    fn refused_events() -> Vec<FetchEvent> {
        vec![FetchEvent::Head { status: 401, content_type: "application/json".into() }, FetchEvent::Chunk { text: REFUSED.into() }, FetchEvent::End]
    }

    fn data_events() -> Vec<FetchEvent> {
        vec![FetchEvent::Head { status: 200, content_type: "application/json".into() }, FetchEvent::Chunk { text: r#"{"data":{"x":1}}"#.into() }, FetchEvent::End]
    }

    #[tokio::test]
    async fn a_401_with_a_new_key_is_sent_again_once_and_only_the_second_answer_is_shown() {
        let center = Center::start_keyed("new-key");
        let (events, asked) = collect_renewing(&keyed_target(center.port, "old-key"), true, Some(keyed_target(center.port, "new-key"))).await;
        assert!(asked);
        assert_eq!(events, data_events());
        let seen = center.requests();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].headers.get("authorization").map(String::as_str), Some("Bearer old-key"));
        assert_eq!(seen[1].headers.get("authorization").map(String::as_str), Some("Bearer new-key"));
        assert_eq!(seen[1].body, seen[0].body);
    }

    #[tokio::test]
    async fn a_401_without_a_new_key_is_not_sent_again_and_shows_as_it_came() {
        // the center hands out no key (403), or a refusal a moment ago holds the request back: `renew` gives nothing
        let center = Center::start_keyed("new-key");
        let (events, asked) = collect_renewing(&keyed_target(center.port, "old-key"), true, None).await;
        assert!(asked);
        assert_eq!(events, refused_events());
        assert_eq!(center.requests().len(), 1);
    }

    #[tokio::test]
    async fn a_new_key_that_is_refused_too_is_not_tried_a_third_time() {
        let center = Center::start_keyed("new-key");
        let (events, _) = collect_renewing(&keyed_target(center.port, "old-key"), true, Some(keyed_target(center.port, "also-wrong"))).await;
        assert_eq!(events, refused_events());
        assert_eq!(center.requests().len(), 2);
    }

    #[tokio::test]
    async fn a_center_that_takes_no_key_is_never_asked_and_an_accepted_key_is_not_renewed() {
        // a pasted remote / our own center: the 401 shows as it is
        let center = Center::start_keyed("new-key");
        let (events, asked) = collect_renewing(&keyed_target(center.port, "old-key"), false, Some(keyed_target(center.port, "new-key"))).await;
        assert!(!asked);
        assert_eq!(events, refused_events());
        assert_eq!(center.requests().len(), 1);
        // the key is accepted: one request, no renewal
        let (events, asked) = collect_renewing(&keyed_target(center.port, "new-key"), true, None).await;
        assert!(!asked);
        assert_eq!(events, data_events());
        assert_eq!(center.requests().len(), 2);
    }

    // -- the request: a remote center that is plain http and not loopback --------------

    #[tokio::test]
    async fn a_plain_http_non_loopback_center_gets_the_document_on_its_graphql_path_with_the_bearer_only() {
        let Some(ip) = non_loopback_ip() else {
            eprintln!("skipped: this host has no non-loopback address");
            return;
        };
        let center = Center::start(|c| reply(c, 200, &[("content-type", "application/json")], r#"{"data":{"x":"あ"}}"#));
        let g = remote_target(ip, center.port, Some("remote-tok"));
        assert_eq!(g.url, format!("http://{ip}:{}/graphql", center.port), "the origin of the MCP url, the graphql path");
        let events = collect(&g, r#"{"query":"{x}","variables":{}}"#, "application/json").await;
        assert_eq!(
            events,
            vec![
                FetchEvent::Head { status: 200, content_type: "application/json".into() },
                FetchEvent::Chunk { text: r#"{"data":{"x":"あ"}}"#.into() },
                FetchEvent::End,
            ]
        );
        let seen = center.requests();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].path, "/graphql");
        assert_eq!(seen[0].body, r#"{"query":"{x}","variables":{}}"#);
        assert_eq!(seen[0].headers.get("authorization").map(String::as_str), Some("Bearer remote-tok"));
        assert_eq!(seen[0].headers.get("accept").map(String::as_str), Some("application/json"));
        assert_eq!(seen[0].headers.get("content-type").map(String::as_str), Some("application/json"));
        assert_eq!(seen[0].headers.get(LAUNCHER_HEADER), None, "a remote center never gets the launcher key");
    }

    #[tokio::test]
    async fn a_redirect_is_reported_not_followed() {
        let Some(ip) = non_loopback_ip() else { return };
        let center = Center::start(|c| reply(c, 302, &[("location", "http://example.invalid/login")], ""));
        let events = collect(&remote_target(ip, center.port, None), "{}", "application/json").await;
        assert_eq!(events.first(), Some(&FetchEvent::Head { status: 302, content_type: String::new() }));
        assert_eq!(center.requests().len(), 1);
    }

    #[tokio::test]
    async fn an_event_stream_comes_through_as_it_arrives_and_a_character_cut_in_two_stays_whole() {
        let Some(ip) = non_loopback_ip() else { return };
        let center = Center::start(|c| {
            let _ = c.write_all(b"HTTP/1.1 200 X\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n");
            let frame = "event: next\ndata: {\"data\":{\"t\":\"あい\"}}\n\n".as_bytes();
            let cut = frame.iter().position(|&b| b == 0xE3).unwrap() + 1; // inside the first character
            let _ = c.write_all(&frame[..cut]);
            let _ = c.flush();
            std::thread::sleep(Duration::from_millis(100));
            let _ = c.write_all(&frame[cut..]);
        });
        let events = collect(&remote_target(ip, center.port, None), "{}", "text/event-stream").await;
        assert_eq!(center.requests()[0].headers.get("accept").map(String::as_str), Some("text/event-stream"));
        assert_eq!(events.first(), Some(&FetchEvent::Head { status: 200, content_type: "text/event-stream".into() }));
        assert_eq!(events.last(), Some(&FetchEvent::End));
        let text: String = events.iter().filter_map(|e| if let FetchEvent::Chunk { text } = e { Some(text.as_str()) } else { None }).collect();
        assert_eq!(text, "event: next\ndata: {\"data\":{\"t\":\"あい\"}}\n\n");
        assert!(!text.contains('\u{FFFD}'));
    }

    #[tokio::test]
    async fn an_unreachable_center_fails_with_a_readable_message() {
        let dead = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let g = remote_target("127.0.0.1".parse().unwrap(), dead, None);
        let events = collect(&g, "{}", "application/json").await;
        assert!(matches!(events.as_slice(), [FetchEvent::Failed { message }] if message.contains("接続できない")), "{events:?}");
    }

    #[tokio::test]
    async fn the_sender_going_away_stops_the_read() {
        let Some(ip) = non_loopback_ip() else { return };
        let center = Center::start(|c| {
            let _ = c.write_all(b"HTTP/1.1 200 X\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n");
            for _ in 0..50 {
                if c.write_all(b": ka\n\n").is_err() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        let mut got = 0;
        fetch_graphql(&build_client(), &remote_target(ip, center.port, None), "{}".into(), "text/event-stream", &mut |_| {
            got += 1;
            got < 2 // the head, then the first chunk: stop there
        })
        .await;
        assert_eq!(got, 2);
    }

    // -- the requests in flight ---------------------------------------------------------

    /// A task that never ends by itself; `dropped` turns true when it is stopped (its future is dropped).
    fn parked() -> (tauri::async_runtime::JoinHandle<()>, Arc<std::sync::atomic::AtomicBool>) {
        struct Flag(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for Flag {
            fn drop(&mut self) {
                self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let dropped = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = Flag(dropped.clone());
        let task = tauri::async_runtime::spawn(async move {
            let _flag = flag;
            std::future::pending::<()>().await;
        });
        (task, dropped)
    }

    async fn stopped(flag: &Arc<std::sync::atomic::AtomicBool>) -> bool {
        for _ in 0..100 {
            if flag.load(std::sync::atomic::Ordering::SeqCst) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    #[tokio::test]
    async fn two_windows_using_the_same_id_neither_overwrite_nor_cancel_each_other() {
        let mut tasks = Tasks::default();
        let (a, a_stopped) = parked();
        let (b, b_stopped) = parked();
        let seq = tasks.next_seq();
        tasks.insert("main", 1, seq, a);
        let seq = tasks.next_seq();
        tasks.insert("workspace-2", 1, seq, b);
        assert_eq!(tasks.map.len(), 2);
        assert!(!stopped(&a_stopped).await && !stopped(&b_stopped).await, "inserting did not stop the other window's request");

        tasks.cancel("workspace-2", 1);
        assert!(stopped(&b_stopped).await);
        assert!(!a_stopped.load(std::sync::atomic::Ordering::SeqCst), "main's request 1 survives workspace-2's cancel of 1");
        assert!(tasks.map.contains_key(&("main".to_string(), 1)));

        tasks.cancel("main", 1);
        assert!(stopped(&a_stopped).await);
        assert!(tasks.map.is_empty());
    }

    #[tokio::test]
    async fn a_reused_id_after_a_reload_stops_the_old_request_and_the_old_ending_leaves_the_new_entry() {
        let mut tasks = Tasks::default();
        let (old, old_stopped) = parked();
        let old_seq = tasks.next_seq();
        tasks.insert("main", 1, old_seq, old);
        let (new, new_stopped) = parked();
        let new_seq = tasks.next_seq();
        tasks.insert("main", 1, new_seq, new);
        assert!(stopped(&old_stopped).await, "the page was reloaded: the request it can no longer cancel is stopped");
        tasks.finish("main", 1, old_seq); // the old task ending late must not take the new entry
        assert!(tasks.map.contains_key(&("main".to_string(), 1)));
        assert!(!new_stopped.load(std::sync::atomic::Ordering::SeqCst));
        tasks.finish("main", 1, new_seq);
        assert!(tasks.map.is_empty());
    }

    #[tokio::test]
    async fn a_window_loading_again_stops_all_of_its_requests_and_only_those() {
        let mut tasks = Tasks::default();
        let (a1, a1_stopped) = parked();
        let (a2, a2_stopped) = parked();
        let (b1, b1_stopped) = parked();
        for (label, id, t) in [("main", 1, a1), ("main", 7, a2), ("workspace-2", 1, b1)] {
            let seq = tasks.next_seq();
            tasks.insert(label, id, seq, t);
        }
        tasks.abort_window("main");
        assert!(stopped(&a1_stopped).await && stopped(&a2_stopped).await);
        assert!(!b1_stopped.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(tasks.map.len(), 1);
    }

    // -- probe -----------------------------------------------------------------------

    async fn probe_with(status: u16, body: &'static str) -> Result<(), String> {
        let center = Center::start(move |c| reply(c, status, &[("content-type", "application/json")], body));
        probe(&build_client(), &remote_target("127.0.0.1".parse().unwrap(), center.port, Some("t"))).await
    }

    #[tokio::test]
    async fn probe_passes_on_data_and_fails_on_everything_else() {
        assert_eq!(probe_with(200, r#"{"data":{"centerInfo":{"launcher":false}}}"#).await, Ok(()));
        let e = probe_with(500, "boom").await.unwrap_err();
        assert!(e.contains("500"), "{e}");
        let e = probe_with(401, "unauthorized").await.unwrap_err();
        assert!(e.contains("401"), "{e}");
        let e = probe_with(404, "Not Found").await.unwrap_err();
        assert!(e.contains("404"), "{e}");
        let e = probe_with(200, r#"{"errors":[{"message":"nope"}]}"#).await.unwrap_err();
        assert!(e.contains("nope"), "{e}");
        let e = probe_with(200, "<html>login</html>").await.unwrap_err();
        assert!(e.contains("GraphQL"), "{e}");
        let e = probe_with(302, "").await.unwrap_err();
        assert!(e.contains("ログイン"), "{e}");
    }

    #[tokio::test]
    async fn probe_fails_when_the_center_is_unreachable() {
        let dead = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let e = probe(&build_client(), &remote_target("127.0.0.1".parse().unwrap(), dead, None)).await.unwrap_err();
        assert!(e.contains("接続できない"), "{e}");
    }
}
