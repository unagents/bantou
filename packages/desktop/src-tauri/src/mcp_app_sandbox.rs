//! The origin of the MCP Apps sandbox proxy (docs/design/mcp-apps-host.md chapter 6; specification 2026-01-26 "Sandbox proxy").
//!
//! The scheme `mcpappsandbox` serves one page, the proxy (packages/ui/mcp-app/sandbox-proxy.html), from an origin other than
//! the app's own. The page is answered with the Content-Security-Policy the Host built (the `csp` query), as a header: the
//! View inside cannot remove it. A policy that is missing or not of the Host's shape is replaced by the restrictive default.
//! No capability names this origin (capabilities/default.json has no `remote`), so the pages in it have no Tauri command.

use tauri::http::{header, Method, Request, Response, StatusCode};

pub(crate) const SCHEME: &str = "mcpappsandbox";

const PROXY_HTML: &str = include_str!("../../../ui/mcp-app/sandbox-proxy.html");

/// The same text as `buildMcpAppCsp(undefined)` in packages/ui/api/mcp-app-sandbox-util.ts (a ui test compares the two).
const DEFAULT_POLICY: &str = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'self'; object-src 'none'";

const MAX_POLICY_BYTES: usize = 16 * 1024;

/// The directives `buildMcpAppCsp` writes. Any other name means the text is not the Host's.
const DIRECTIVES: [&str; 10] = [
    "default-src",
    "script-src",
    "style-src",
    "img-src",
    "font-src",
    "media-src",
    "connect-src",
    "frame-src",
    "base-uri",
    "object-src",
];

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A policy of the Host's shape: printable ASCII on one line (nothing can start another header or another policy), starting
/// with `default-src 'none'`, only the known directives, and neither `'unsafe-eval'` nor a bare `*`.
fn accepted(policy: &str) -> bool {
    if policy.len() > MAX_POLICY_BYTES || policy.contains(',') || !policy.bytes().all(|c| (0x20..=0x7e).contains(&c)) {
        return false;
    }
    let mut first = true;
    for directive in policy.split(';') {
        let directive = directive.trim();
        if first && directive != "default-src 'none'" {
            return false;
        }
        first = false;
        let mut words = directive.split(' ');
        if !DIRECTIVES.contains(&words.next().unwrap_or("")) {
            return false;
        }
        if words.any(|w| w == "'unsafe-eval'" || w == "*") {
            return false;
        }
    }
    true
}

/// The policy of the answer: the `csp` query when it is acceptable, the restrictive default otherwise.
pub(crate) fn policy(query: Option<&str>) -> String {
    query
        .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("csp=")))
        .and_then(percent_decode)
        .filter(|p| accepted(p))
        .unwrap_or_else(|| DEFAULT_POLICY.to_string())
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    let mut r = Response::new(Vec::new());
    *r.status_mut() = status;
    r
}

/// The answer of the scheme: the proxy page for `GET /`, nothing else.
pub(crate) fn respond(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    if request.method() != Method::GET || !matches!(uri.path(), "" | "/") {
        return empty(StatusCode::NOT_FOUND);
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, policy(uri.query()))
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .body(PROXY_HTML.as_bytes().to_vec())
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(uri: &str) -> Response<Vec<u8>> {
        respond(&Request::builder().method(Method::GET).uri(uri).body(Vec::new()).unwrap())
    }
    fn csp(r: &Response<Vec<u8>>) -> &str {
        r.headers().get(header::CONTENT_SECURITY_POLICY).unwrap().to_str().unwrap()
    }

    #[test]
    fn the_proxy_is_served_with_the_default_policy() {
        let r = get("mcpappsandbox://localhost/");
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(csp(&r), DEFAULT_POLICY);
        assert_eq!(r.headers().get(header::CONTENT_TYPE).unwrap(), "text/html; charset=utf-8");
        assert!(std::str::from_utf8(r.body()).unwrap().contains("ui/notifications/sandbox-"));
    }

    #[test]
    fn the_policy_of_the_host_becomes_the_header() {
        let p = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example; connect-src https://api.example";
        let q = p.replace(' ', "%20").replace('\'', "%27").replace(';', "%3B").replace(':', "%3A").replace('/', "%2F");
        assert_eq!(csp(&get(&format!("mcpappsandbox://localhost/?csp={q}"))), p);
        assert_eq!(csp(&get(&format!("http://mcpappsandbox.localhost/?x=1&csp={q}"))), p);
    }

    #[test]
    fn a_policy_that_is_not_the_hosts_falls_back_to_the_default() {
        for bad in [
            "script-src *",
            "default-src *",
            "default-src 'none'; script-src 'unsafe-eval'",
            "default-src 'none'; script-src *",
            "default-src 'none'; sandbox allow-top-navigation",
            "default-src 'none', default-src *",
            "default-src 'none'\r\nX-Other: 1",
            "default-src 'none'; img-src \u{3042}",
        ] {
            assert!(!accepted(bad), "{bad}");
        }
        assert_eq!(policy(Some("csp=%zz")), DEFAULT_POLICY);
        assert_eq!(policy(Some("csp=%+f")), DEFAULT_POLICY);
        assert_eq!(policy(Some("csp=default-src%20*")), DEFAULT_POLICY);
        assert_eq!(policy(Some("other=1")), DEFAULT_POLICY);
        assert_eq!(policy(None), DEFAULT_POLICY);
        assert!(accepted(DEFAULT_POLICY));
    }

    #[test]
    fn nothing_else_is_served() {
        assert_eq!(get("mcpappsandbox://localhost/index.html").status(), StatusCode::NOT_FOUND);
        assert_eq!(get("mcpappsandbox://localhost/../tauri.conf.json").status(), StatusCode::NOT_FOUND);
        let post = Request::builder().method(Method::POST).uri("mcpappsandbox://localhost/").body(Vec::new()).unwrap();
        assert_eq!(respond(&post).status(), StatusCode::NOT_FOUND);
    }

    /// The sandbox origin gets no Tauri command only while no capability names a remote origin: a `remote` entry in any
    /// capability file must be reviewed against this scheme before it is added.
    #[test]
    fn no_capability_names_a_remote_origin() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut seen = 0;
        for entry in std::fs::read_dir(&dir).expect("capabilities directory") {
            let path = entry.expect("capability entry").path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("capability file");
            assert!(!text.contains("\"remote\""), "{} names a remote origin", path.display());
            seen += 1;
        }
        assert!(seen > 0, "no capability file was read");
    }
}
