//! What the app asks the running center (its child) over GraphQL: its version, and the sessions an update would interrupt.
//!
//! With the center's own token: the `token` of its config, else the `internal-token` it made in the state dir
//! (`packages/center/src/daemon.ts`). Through `/usr/bin/curl`, which gets the token on its input, not in its arguments.

use crate::update_release::Version;
use crate::{center, log};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const QUERY: &str = "{ centerUpdate { currentVersion workingSessions { name state } } }";
const INTERNAL_TOKEN_NAME: &str = "internal-token";

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct WorkingSession {
    pub name: String,
    /// `working`, `needs_input`, `unknown` or `remote`.
    pub state: String,
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct CenterInfo {
    pub version: Version,
    pub working: Vec<WorkingSession>,
}

/// Asks the center of this app. The error is the reason for the user.
pub fn ask() -> Result<CenterInfo, String> {
    let config = fs::read_to_string(center::config_path()).unwrap_or_default();
    ask_at(center::port_of(&config), &token(&config, &log::state_dir())?)
}

/// The token the center takes, as the center picks it.
fn token(config: &str, state_dir: &Path) -> Result<String, String> {
    let of_config = serde_json::from_str::<Value>(config).ok().and_then(|v| v.get("token")?.as_str().map(String::from)).filter(|t| !t.is_empty());
    let token = match of_config {
        Some(t) => t,
        None => fs::read_to_string(state_dir.join(INTERNAL_TOKEN_NAME)).map_err(|e| format!("center の token を読めない: {e}"))?.trim().to_string(),
    };
    // It becomes a header line.
    if token.is_empty() || token.chars().any(char::is_control) {
        return Err("center の token を使えない".to_string());
    }
    Ok(token)
}

fn ask_at(port: u16, token: &str) -> Result<CenterInfo, String> {
    let mut child = Command::new("/usr/bin/curl")
        .args(["-q", "-sS", "--noproxy", "*", "--max-time", "5", "-H", "@-", "-H", "Content-Type: application/json"])
        .args(["--data-binary", &json!({ "query": QUERY }).to_string(), &format!("http://127.0.0.1:{port}/graphql")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("curl を実行できない: {e}"))?;
    if let Some(mut input) = child.stdin.take() {
        let _ = input.write_all(format!("Authorization: Bearer {token}\n").as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| format!("curl を待てない: {e}"))?;
    if !out.status.success() {
        return Err(format!("center に通信できない: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    parse_answer(&String::from_utf8_lossy(&out.stdout))
}

/// All or nothing: a list that is not complete would hide a session at work.
fn parse_answer(body: &str) -> Result<CenterInfo, String> {
    let v: Value = serde_json::from_str(body).map_err(|_| "center の答えを読めない".to_string())?;
    if let Some(e) = v.get("errors").and_then(|e| e.get(0)) {
        return Err(format!("center が答えない: {}", e.get("message").and_then(Value::as_str).unwrap_or("理由なし")));
    }
    let unreadable = || "center の答えを読めない".to_string();
    let update = v.pointer("/data/centerUpdate").ok_or_else(unreadable)?;
    let version = update.get("currentVersion").and_then(Value::as_str).and_then(Version::parse).ok_or_else(unreadable)?;
    let working = update
        .get("workingSessions")
        .and_then(Value::as_array)
        .and_then(|list| {
            let word = |s: &Value, key: &str| s.get(key)?.as_str().map(String::from);
            list.iter().map(|s| Some(WorkingSession { name: word(s, "name")?, state: word(s, "state")? })).collect::<Option<Vec<_>>>()
        })
        .ok_or_else(unreadable)?;
    Ok(CenterInfo { version, working })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update_run::tests::TestDir;
    use std::io::{BufRead, BufReader, Read};
    use std::net::TcpListener;

    const ANSWER: &str = r#"{"data":{"centerUpdate":{"currentVersion":"0.1.80","workingSessions":[{"name":"a","state":"working"},{"name":"b","state":"unknown"}]}}}"#;

    #[test]
    fn the_token_is_the_configs_or_the_centers_own() {
        let t = TestDir::new();
        assert!(token("{}", &t.0).unwrap_err().contains("token を読めない"));
        fs::write(t.0.join(INTERNAL_TOKEN_NAME), "internal-internal\n").unwrap();
        assert_eq!(token("{}", &t.0).unwrap(), "internal-internal");
        assert_eq!(token("", &t.0).unwrap(), "internal-internal");
        assert_eq!(token(r#"{"token":""}"#, &t.0).unwrap(), "internal-internal");
        assert_eq!(token(r#"{"token":"config-config"}"#, &t.0).unwrap(), "config-config");
        assert!(token(r#"{"token":"a\nX-Other: 1"}"#, &t.0).is_err());
        fs::write(t.0.join(INTERNAL_TOKEN_NAME), "\n").unwrap();
        assert!(token("{}", &t.0).is_err());
    }

    #[test]
    fn the_center_is_asked_with_the_token() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let seen = std::thread::spawn(move || {
            let (stream, _) = server.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let mut head = Vec::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                head.push(line.trim().to_string());
            }
            let len: usize = head.iter().find_map(|h| h.to_ascii_lowercase().strip_prefix("content-length: ").map(|n| n.parse().unwrap())).unwrap();
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            write!(reader.get_mut(), "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{ANSWER}", ANSWER.len()).unwrap();
            (head, serde_json::from_slice::<Value>(&body).unwrap())
        });
        let info = ask_at(port, "token-token-token").unwrap();
        let (head, body) = seen.join().unwrap();
        assert_eq!(head[0], "POST /graphql HTTP/1.1");
        assert!(head.iter().any(|h| h == "Authorization: Bearer token-token-token"), "{head:?}");
        assert_eq!(body["query"], QUERY);
        assert_eq!(info.version.to_string(), "0.1.80");
        assert_eq!(info.working.iter().map(|s| (s.name.as_str(), s.state.as_str())).collect::<Vec<_>>(), [("a", "working"), ("b", "unknown")]);
    }

    #[test]
    fn an_answer_without_the_whole_list_is_an_error() {
        // nobody listens on port 1
        assert!(ask_at(1, "token-token-token").unwrap_err().starts_with("center に通信できない"));
        assert!(parse_answer(r#"{"errors":[{"message":"Cannot query field"}]}"#).unwrap_err().contains("Cannot query field"));
        assert!(parse_answer(r#"{"error":"unauthorized"}"#).is_err());
        assert!(parse_answer("<html>").is_err());
        let with = |list: &str| parse_answer(&format!(r#"{{"data":{{"centerUpdate":{{"currentVersion":"0.1.80","workingSessions":{list}}}}}}}"#));
        assert_eq!(with("[]").unwrap().working, []);
        for list in ["null", "{}", r#"[{"name":"a"}]"#, r#"[{"name":"a","state":"working"},null]"#] {
            assert!(with(list).is_err(), "{list}");
        }
    }
}
