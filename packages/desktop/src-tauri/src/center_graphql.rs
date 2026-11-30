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
            let msg = format!("{} に接続できない: {}", g.url, e.without_url());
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

/// The client of every GraphQL request (no redirect following) and the requests in flight, so one can be stopped.
pub struct GraphqlFetches {
    pub(crate) client: reqwest::Client,
    tasks: Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for GraphqlFetches {
    fn default() -> Self {
        Self { client: build_client(), tasks: Mutex::new(HashMap::new()) }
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
    let g = match target(app).map_err(|e| e.to_string()).and_then(|t| graphql_target_of(&t)) {
        Ok(g) => g,
        Err(message) => {
            let _ = channel.send(FetchEvent::Failed { message });
            return;
        }
    };
    fetch_graphql(client, &g, body, &accept, &mut |e| channel.send(e).is_ok()).await;
}

/// Send one GraphQL document to the center in use. The answer arrives on `on_event`; the command itself returns at once.
/// `id` is chosen by the webview, to stop the request with `center_graphql_cancel`.
#[tauri::command]
pub fn center_graphql_fetch(
    app: tauri::AppHandle,
    fetches: tauri::State<'_, GraphqlFetches>,
    id: u64,
    body: String,
    accept: String,
    on_event: Channel<FetchEvent>,
) {
    let client = fetches.client.clone();
    // Held until the task is registered: a task that ends at once must find its entry to remove.
    let mut tasks = fetches.tasks.lock().unwrap_or_else(|e| e.into_inner());
    let task = tauri::async_runtime::spawn(async move {
        run(&app, &client, body, accept, &on_event).await;
        let fetches = app.state::<GraphqlFetches>();
        fetches.tasks.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    });
    tasks.insert(id, task);
}

/// Stop request `id` (its connection is closed). Nothing happens for one that has finished.
#[tauri::command]
pub fn center_graphql_cancel(fetches: tauri::State<'_, GraphqlFetches>, id: u64) {
    if let Some(task) = fetches.tasks.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
        task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::center_mcp::{Target, TargetSource, LAUNCHER_HEADER};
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
        let t = Target { url: format!("http://{ip}:{port}/mcp"), token: token.map(str::to_string), source: TargetSource::Remote };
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
