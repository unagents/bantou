//! The latest release of bantou on GitHub (docs/design/center-update-button.md 3.1).
//!
//! Asked only when the user presses "更新を確認" (menu bar, or the desktop through the socket): nothing here runs on a timer.
//! The answer gives the version (the tag), the dmg and its sha256 (the asset's `digest`). It is fetched with macOS's own
//! `/usr/bin/curl`, so the app needs no HTTP / TLS crate.

use serde_json::Value;
use std::fmt;
use std::process::{Command, Stdio};

pub const LATEST_URL: &str = "https://api.github.com/repos/unagents/bantou/releases/latest";
/// Where the dmg must be: the updater is never handed a URL of another place.
const DOWNLOAD_PREFIX: &str = "https://github.com/unagents/bantou/releases/download/";

/// `X.Y.Z`, compared by number.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
pub struct Version(u64, u64, u64);

impl Version {
    /// Digits and two dots only (no `v`, no pre-release).
    pub fn parse(text: &str) -> Option<Version> {
        let mut parts = text.split('.').map(|p| if p.bytes().all(|b| b.is_ascii_digit()) { p.parse::<u64>().ok() } else { None });
        let v = Version(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(v)
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// The dmg of a release.
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Dmg {
    pub url: String,
    /// 64 hex digits, lower case.
    pub sha256: String,
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Latest {
    pub version: Version,
    /// The error is why this release cannot be installed (it only matters when the release is newer).
    pub dmg: Result<Dmg, String>,
}

/// Reads the answer of `LATEST_URL`.
pub fn parse_latest(body: &str) -> Result<Latest, String> {
    let v: Value = serde_json::from_str(body).map_err(|_| "GitHub の答えを読めない（JSON でない）".to_string())?;
    let tag = v.get("tag_name").and_then(Value::as_str).ok_or("GitHub の答えを読めない（tag が無い）")?;
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok_or_else(|| format!("GitHub の答えを読めない（版でない tag: {tag}）"))?;
    Ok(Latest { version, dmg: find_dmg(&v, version) })
}

fn find_dmg(release: &Value, version: Version) -> Result<Dmg, String> {
    let name = format!("bantou_{version}_aarch64.dmg");
    let asset = release
        .get("assets")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().find(|x| x.get("name").and_then(Value::as_str) == Some(&name)))
        .ok_or_else(|| format!("{version} が出ているが、dmg（{name}）が無いので更新できない"))?;
    let url = asset
        .get("browser_download_url")
        .and_then(Value::as_str)
        .filter(|u| u.starts_with(DOWNLOAD_PREFIX) && u.ends_with(&name))
        .ok_or_else(|| format!("{version} が出ているが、dmg の URL が想定と違うので更新できない"))?;
    let sha256 = asset
        .get("digest")
        .and_then(Value::as_str)
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| format!("{version} が出ているが、dmg の sha256（digest）が無いので更新できない"))?;
    Ok(Dmg { url: url.to_string(), sha256: sha256.to_ascii_lowercase() })
}

/// The body of `url` (https only). The error is the reason for the user.
pub fn fetch(url: &str) -> Result<String, String> {
    let out = Command::new("/usr/bin/curl")
        // `-q` first: no ~/.curlrc. The last line of the output is the HTTP status.
        .args(["-q", "-sS", "-L", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "10", "--max-time", "20"])
        .args(["--max-filesize", "4194304", "-A", "bantou-center-app", "-H", "Accept: application/vnd.github+json"])
        .args(["-w", "\n%{http_code}", url])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("curl を実行できない: {e}"))?;
    if !out.status.success() {
        return Err(format!("GitHub に通信できない: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    body_of(&String::from_utf8_lossy(&out.stdout))
}

/// Splits the output of `curl -w '\n%{http_code}'`.
fn body_of(output: &str) -> Result<String, String> {
    match output.rsplit_once('\n') {
        Some((body, "200")) => Ok(body.to_string()),
        // 403 / 429: the limit of requests without authentication (60 an hour).
        Some((_, code @ ("403" | "429"))) => Err(format!("GitHub が断った（HTTP {code}。回数の上限なら、1 時間ほど後にもう 1 度）")),
        Some((_, code)) => Err(format!("GitHub の答えが HTTP {code}")),
        None => Err("GitHub の答えを読めない".to_string()),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;

    pub const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// An answer of the API with the parts that are read (and other assets around the dmg).
    pub fn release(version: &str) -> Value {
        let base = format!("{DOWNLOAD_PREFIX}v{version}");
        json!({
            "tag_name": format!("v{version}"),
            "assets": [
                { "name": "latest.json", "browser_download_url": format!("{base}/latest.json"), "digest": format!("sha256:{}", "f".repeat(64)) },
                {
                    "name": format!("bantou_{version}_aarch64.dmg"),
                    "browser_download_url": format!("{base}/bantou_{version}_aarch64.dmg"),
                    "digest": format!("sha256:{SHA}"),
                },
            ],
        })
    }

    #[test]
    fn versions_are_compared_by_number() {
        let v = |t| Version::parse(t).unwrap();
        assert!(v("0.1.100") > v("0.1.99"));
        assert!(v("0.2.0") > v("0.1.99"));
        assert!(v("1.0.0") > v("0.99.99"));
        assert_eq!(v("0.1.80"), v("0.1.80"));
        assert_eq!(v("0.1.80").to_string(), "0.1.80");
        for bad in ["", "v0.1.80", "0.1", "0.1.80.1", "0.1.80-rc1", "0.1.+8", "0..1", "0.1.x", " 0.1.80"] {
            assert_eq!(Version::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_dmg_and_its_sha256_come_from_the_release() {
        let latest = parse_latest(&release("0.1.81").to_string()).unwrap();
        assert_eq!(latest.version, Version(0, 1, 81));
        let dmg = latest.dmg.unwrap();
        assert_eq!(dmg.url, "https://github.com/unagents/bantou/releases/download/v0.1.81/bantou_0.1.81_aarch64.dmg");
        assert_eq!(dmg.sha256, SHA);
    }

    #[test]
    fn a_release_without_the_dmg_or_the_digest_cannot_be_installed() {
        let reason = |r: Value| parse_latest(&r.to_string()).unwrap().dmg.unwrap_err();
        let mut no_dmg = release("0.1.81");
        no_dmg["assets"].as_array_mut().unwrap().remove(1);
        assert!(reason(no_dmg).contains("dmg（bantou_0.1.81_aarch64.dmg）が無い"));
        let mut no_assets = release("0.1.81");
        no_assets.as_object_mut().unwrap().remove("assets");
        assert!(reason(no_assets).contains("が無い"));
        // the dmg of another version is not taken
        let mut other = release("0.1.81");
        other["assets"][1]["name"] = json!("bantou_0.1.80_aarch64.dmg");
        assert!(reason(other).contains("が無い"));
        let h = "sha256:".to_string();
        for digest in [Value::Null, json!(""), json!(SHA), json!("sha512:00"), json!("sha256:00"), json!(h.clone() + &"g".repeat(64)), json!(h + SHA + "0")] {
            let mut r = release("0.1.81");
            r["assets"][1]["digest"] = digest.clone();
            assert!(reason(r).contains("digest"), "{digest}");
        }
        for url in ["http://github.com/unagents/bantou/releases/download/v0.1.81/bantou_0.1.81_aarch64.dmg", "https://example.com/bantou_0.1.81_aarch64.dmg"] {
            let mut r = release("0.1.81");
            r["assets"][1]["browser_download_url"] = json!(url);
            assert!(reason(r).contains("URL"), "{url}");
        }
    }

    #[test]
    fn a_broken_answer_is_an_error() {
        assert!(parse_latest("<html>").unwrap_err().contains("JSON でない"));
        assert!(parse_latest("").unwrap_err().contains("JSON でない"));
        assert!(parse_latest("{}").unwrap_err().contains("tag が無い"));
        assert!(parse_latest(r#"{"tag_name":"nightly"}"#).unwrap_err().contains("nightly"));
    }

    #[test]
    fn a_failed_request_gives_the_reason() {
        assert_eq!(body_of("{}\n200").unwrap(), "{}");
        assert_eq!(body_of("{\n}\n200").unwrap(), "{\n}");
        assert!(body_of("{}\n403").unwrap_err().contains("上限"));
        assert!(body_of("{}\n404").unwrap_err().contains("HTTP 404"));
        assert!(body_of("").is_err());
        // nothing listens there; plain http is refused by curl itself
        assert!(fetch("https://127.0.0.1:1/").unwrap_err().starts_with("GitHub に通信できない: curl"));
        assert!(fetch("http://127.0.0.1:1/").unwrap_err().contains("rotocol"));
    }
}
