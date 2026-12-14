//! URL helpers and the HTTP client for the host app's requests to the center (`attachment.rs`, `center_mcp.rs`,
//! `center_key.rs`). The terminal requests (input, size, output) that used to live here are gone (0.1.102).
//!
//! The center URL / credential are the ones of the target (`center_mcp::target`).

use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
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
