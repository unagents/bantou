//! Requests of the host app to a center session, for the one thing the webview does not do itself: typing the
//! paths of attached files into the session's pty (`attachment.rs`). The terminal's output, keystrokes and size go
//! from the webview by GraphQL (`packages/ui/api/terminal.ts`); the stream and input commands that used to live here
//! are gone.
//!
//! The center URL / credential are the ones of the target (`center_mcp::target`).

use crate::error::{CmdResult, CommandError};
use serde_json::Value;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const POST_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest response body written to the log.
const LOG_BODY_CHARS: usize = 2000;

/// A response body for the log: cut at `LOG_BODY_CHARS`, newlines folded so it stays one line.
pub(crate) fn clip_body(body: &str) -> String {
    let t: String = body.chars().take(LOG_BODY_CHARS).collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { "(empty body)".to_string() } else { t }
}

/// `<origin of the MCP url>/sessions/<name>/<tail>`; the name is percent-encoded as a path segment.
pub fn session_url(mcp_url: &str, session: &str, tail: &str) -> Result<reqwest::Url, String> {
    center_url(mcp_url, &["sessions", session, tail])
}

/// `<origin of the MCP url>/<segments...>` (segments are percent-encoded as path segments).
pub fn center_url(mcp_url: &str, segments: &[&str]) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(mcp_url).map_err(|e| format!("center の URL が不正: {e}"))?;
    url.set_query(None);
    url.set_fragment(None);
    url.path_segments_mut()
        .map_err(|_| "center の URL が不正".to_string())?
        .clear()
        .extend(segments.iter().copied());
    Ok(url)
}

pub(crate) fn http() -> reqwest::Client {
    crate::ensure_crypto_provider();
    reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT).build().expect("reqwest client")
}

/// The HTTP client of these requests (one per app).
#[derive(Default)]
pub struct Terminals {
    client: Mutex<Option<reqwest::Client>>,
}

impl Terminals {
    pub(crate) fn client(&self) -> reqwest::Client {
        self.client.lock().unwrap().get_or_insert_with(http).clone()
    }
}

/// POST `body` to `/sessions/<session>/<tail>` of the center in use.
pub(crate) async fn post(app: &tauri::AppHandle, session: &str, tail: &str, body: Value) -> CmdResult<()> {
    let t = crate::center_mcp::target(app)?;
    let url = session_url(&t.url, session, tail).map_err(CommandError::Other)?;
    let client = app.state::<Terminals>().client();
    let mut req = client.post(url.clone()).timeout(POST_TIMEOUT).json(&body);
    if let Some(tok) = &t.token {
        req = req.header("authorization", format!("Bearer {tok}"));
    }
    // What was sent, for the log: only the length (what is typed stays out).
    let sent = format!("{} bytes (base64)", body["data"].as_str().map_or(0, str::len));
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            log::warn!("terminal {tail} [{session}]: cannot reach {url}: {e} (sent {sent})");
            return Err(CommandError::other(format!("{url} に接続できない: {e}")));
        }
    };
    if resp.status().as_u16() == 204 || resp.status().is_success() {
        return Ok(());
    }
    let code = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    log::warn!("terminal {tail} [{session}]: HTTP {code}: {} (sent {sent})", clip_body(&text));
    let reason = if code == 409 { "セッションは動いていない".to_string() } else { text.chars().take(200).collect() };
    Err(CommandError::other(format!("center が {code} を返した: {reason}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_url_uses_the_mcp_origin_and_encodes_the_name() {
        let u = session_url("http://127.0.0.1:7910/mcp", "master cap/1", "output").unwrap();
        assert_eq!(u.as_str(), "http://127.0.0.1:7910/sessions/master%20cap%2F1/output");
        let u = session_url("http://mac200:7910/mcp?x=1", "a", "input").unwrap();
        assert_eq!(u.as_str(), "http://mac200:7910/sessions/a/input");
        assert!(session_url("not a url", "a", "input").is_err());
    }

    #[test]
    fn clip_body_is_one_line_and_bounded() {
        assert_eq!(clip_body(""), "(empty body)");
        assert_eq!(clip_body("a\n  b\r\nc"), "a b c");
        assert_eq!(clip_body(&"x".repeat(LOG_BODY_CHARS + 50)).chars().count(), LOG_BODY_CHARS);
    }
}
