//! bantou-center sidecar.
//!
//! The center (`packages/center`, a bun-compiled binary bundled as
//! `externalBin`) is started by the app when `center.enabled` is set. Settings
//! live in the shared `SETTINGS_FILE` store under `CENTER_KEY`; the frontend
//! only talks to the commands below. The sidecar reads a config JSON that is
//! regenerated from the settings on every (re)start.

use crate::error::{CmdResult, CommandError};
use crate::workspace::SETTINGS_FILE;
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_store::StoreExt;

const CENTER_KEY: &str = "center";
/// Emitted (payload: `"running"`) each time the sidecar is spawned. The center may not be
/// listening yet at that moment; the frontend reads the session list again and keeps retrying
/// until it answers.
pub const CENTER_RUNNING_EVENT: &str = "bantou://center-running";
const SIDECAR_NAME: &str = "bantou-center";
const DEFAULT_PORT: u32 = 7910;
/// What the center listens on: always every address (LAN, Tailscale ...); the token guards it.
/// The IP the user picks (`CenterSettings::bind`) only decides the host of the connection settings.
const LISTEN_BIND: &str = "0.0.0.0";
/// Shortest token the center accepts (mirrors `MIN_TOKEN_LEN` in `packages/center/src/config.ts`).
pub const MIN_TOKEN_LEN: usize = 12;
const GENERATED_TOKEN_LEN: usize = 32;
const BASE62: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/// Lines kept for the status panel.
const LOG_LINES: usize = 20;
/// Grace for SIGTERM before SIGKILL. The center's own shutdown waits stopGraceMs (5 s)
/// for its remote-control children and then hard-exits after another 5 s, so we must
/// outlast that (10 s) with margin or we would SIGKILL a center that is still cleaning up.
/// (The center's hard-exit timer also SIGKILLs its children's process groups first, so a
/// center that is allowed to reach it leaves no orphan; a center SIGKILLed by us does, and the
/// next center reaps it at start.)
const STOP_GRACE: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_millis(100);
/// Auto-restart after an abnormal exit: first delay, doubled per consecutive failure, capped.
const RESTART_BASE: Duration = Duration::from_secs(2);
const RESTART_MAX: Duration = Duration::from_secs(60);
/// More than `MAX_FAILURES` abnormal exits within `FAILURE_WINDOW` stops the retrying.
const FAILURE_WINDOW: Duration = Duration::from_secs(600);
const MAX_FAILURES: usize = 5;
/// A run at least this long counts as healthy and clears the failure history.
const HEALTHY_AFTER: Duration = Duration::from_secs(300);
/// Log lines quoted in the error once the retrying is given up.
const ERROR_TAIL_LINES: usize = 5;

/// Default workspace (`~` is the home directory, resolved when the config is written).
const DEFAULT_WORKSPACE: &str = "~/.bantou";

/// A center on another host, taken from a pasted connection snippet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CenterRemote {
    pub url: String,
    /// Bearer token from the snippet. None: the snippet had none (the center will answer 401).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// A center running as a server (bantou-center, form (b) of docs/design/center-graphql-server.md): named by its IP alone.
/// The key the center hands out on the first connection is kept apart (`center_key.rs`), never in these settings;
/// a bearer token typed by the user is saved inside `server` (`token`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CenterServer {
    /// IP address of the center's host (no discovery: decision 4).
    pub host: String,
    /// Only when the center's port was changed from the default (7910).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u32>,
    /// Bearer token typed in the settings; it is stored here, inside `server`. None: the key the center hands out is used (`center_key.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

impl CenterServer {
    pub fn port(&self) -> u32 {
        self.port.unwrap_or(DEFAULT_PORT)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CenterSettings {
    pub enabled: bool,
    pub port: u32,
    /// The IP the connection settings (mcp.json / claude mcp add) name as the URL host. Not what the
    /// center listens on (always `LISTEN_BIND`). Empty: nothing saved, the default IP applies.
    pub bind: String,
    /// The one workspace directory handed to the center as its `workspace` (the parent of `<workspace>/<name>` for `session_create` without a path). `~` / `~/x` or absolute.
    pub workspace: String,
    /// Absolute path of the claude executable. Unset: the center resolves it via a login shell.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_path: Option<String>,
    /// Bearer token the sidecar center requires on `/mcp`. Minted on first load when empty.
    pub token: String,
    /// Center on another host this desktop connects to (used instead of the sidecar when set).
    /// The old `remoteUrl` key of earlier versions is not read: serde drops unknown keys and
    /// the next save writes the new shape.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<CenterRemote>,
    /// The server center (b) this desktop connects to by IP (used when the own center is off; wins over an old `remote`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<CenterServer>,
}

impl Default for CenterSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
            bind: String::new(),
            workspace: DEFAULT_WORKSPACE.to_string(),
            claude_path: None,
            token: String::new(),
            remote: None,
            server: None,
        }
    }
}

/// A fresh random Bearer token (32-char base62 from the thread CSPRNG, like Cork's `mint_token`).
pub fn mint_token() -> String {
    let mut rng = rand::rng();
    (0..GENERATED_TOKEN_LEN)
        .map(|_| BASE62[rng.random_range(0..BASE62.len())] as char)
        .collect()
}

/// Settings with a usable token: an empty or too-short stored token is replaced by a fresh one.
/// The flag says whether it was replaced (so the caller persists it).
pub fn ensure_token(mut s: CenterSettings) -> (CenterSettings, bool) {
    if s.token.chars().count() >= MIN_TOKEN_LEN {
        return (s, false);
    }
    s.token = mint_token();
    (s, true)
}

/// Reject settings the center would refuse (mirrors `packages/center/src/config.ts`),
/// and normalise empty optionals to `None`.
pub fn validate_settings(mut s: CenterSettings) -> Result<CenterSettings, String> {
    if !(1..=65535).contains(&s.port) {
        return Err(format!("port は 1〜65535: {}", s.port));
    }
    s.bind = s.bind.trim().to_string();
    if s.bind.chars().any(char::is_whitespace) {
        return Err("bind が不正".to_string());
    }
    s.workspace = s.workspace.trim().to_string();
    if s.workspace.is_empty() {
        s.workspace = DEFAULT_WORKSPACE.to_string();
    }
    if !(s.workspace == "~" || s.workspace.starts_with("~/") || Path::new(&s.workspace).is_absolute()) {
        return Err(format!("workspace は絶対パスか ~ 始まりで指定する: {}", s.workspace));
    }
    s.claude_path = s.claude_path.take().map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    if let Some(p) = &s.claude_path {
        if !Path::new(p).is_absolute() {
            return Err("claudePath は絶対パスで指定する".to_string());
        }
    }
    if !s.token.is_empty() && s.token.chars().count() < MIN_TOKEN_LEN {
        return Err(format!("token は {MIN_TOKEN_LEN} 文字以上"));
    }
    if let Some(r) = &mut s.remote {
        r.url = r.url.trim().to_string();
        if !(r.url.starts_with("http://") || r.url.starts_with("https://")) {
            return Err("remote の url は http(s):// で始める".to_string());
        }
        r.url = crate::center_mcp::normalize_remote(&r.url);
        r.token = r.token.take().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    }
    // An empty IP means "no server".
    s.server = s.server.take().filter(|v| !v.host.trim().is_empty());
    if let Some(v) = &mut s.server {
        let host = v.host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
        let ip: std::net::IpAddr = host.parse().map_err(|_| format!("server は IP で指定する: {}", v.host.trim()))?;
        v.host = ip.to_string();
        if let Some(p) = v.port {
            if !(1..=65535).contains(&p) {
                return Err(format!("server の port は 1〜65535: {p}"));
            }
        }
        // The default port is "not entered".
        v.port = v.port.filter(|p| *p != DEFAULT_PORT);
        // A blank token is "none" (the center's key is used).
        v.token = v.token.take().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    }
    Ok(s)
}

/// `~` / `~/x` against `home`; anything else as is.
pub fn resolve_workspace(workspace: &str, home: &Path) -> PathBuf {
    if workspace == "~" {
        home.to_path_buf()
    } else if let Some(rest) = workspace.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(workspace)
    }
}

/// Config file for the center: no projects (no session is started at launch). The workspace is passed
/// as `workspace`, which the center uses only as the default place for `session_create` without a path.
/// The picked IP (`bind`) goes in as `publicHost`: the center listens on `LISTEN_BIND` (wildcard), so
/// without it the center cannot name its own ws URL for `launch` (`remote_send` fails). Empty: omitted.
pub fn build_config(s: &CenterSettings, home: &Path) -> serde_json::Value {
    let mut remote_control = serde_json::json!({});
    if let Some(v) = &s.claude_path {
        remote_control["claude"] = v.clone().into();
    }
    let mut cfg = serde_json::json!({
        "workspace": resolve_workspace(&s.workspace, home).to_string_lossy(),
        "remoteControl": remote_control,
    });
    if !s.token.is_empty() {
        cfg["token"] = s.token.clone().into();
    }
    if !s.bind.is_empty() {
        cfg["publicHost"] = s.bind.clone().into();
    }
    // The port the desktop decided goes in the config; the center reads it from there (design #35, no `--port`).
    cfg["port"] = s.port.into();
    cfg
}

/// No `--port`: the center listens on the `port` of the config (`build_config`) and nowhere else.
pub fn sidecar_args(config: &Path) -> Vec<String> {
    vec![
        "--transport".into(),
        "http".into(),
        "--bind".into(),
        LISTEN_BIND.into(),
        "--config".into(),
        config.to_string_lossy().into_owned(),
    ]
}

fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|e| format!("HOME を解決できない: {e}"))?;
    Ok(home.join(".local/share/bantou/center.json"))
}

/// Whether applying `new` needs a stop/start. `running_with` is the settings the live
/// center was started with (None when not running). `remote` is not passed to the
/// center, so it never forces a restart. `bind` (written as `publicHost`, read by the center only
/// at startup), `claude_path` and `token` change what the child gets, so they do.
pub fn needs_restart(running_with: Option<&CenterSettings>, new: &CenterSettings) -> bool {
    match running_with {
        Some(old) => {
            !new.enabled || old.port != new.port
                || old.bind != new.bind
                || old.workspace != new.workspace
                || old.claude_path != new.claude_path
                || old.token != new.token
        }
        None => new.enabled,
    }
}

fn write_config(s: &CenterSettings, path: &Path, home: &Path) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let ws = resolve_workspace(&s.workspace, home);
    std::fs::create_dir_all(&ws).map_err(|e| format!("{}: {e}", ws.display()))?;
    let text = serde_json::to_string_pretty(&build_config(s, home)).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

/// Delay before restart number `n` (0-based consecutive failure): 2 s, 4 s, ... capped at 60 s.
pub fn backoff_delay(n: usize) -> Duration {
    let mult = 1u32 << n.min(16);
    RESTART_BASE.saturating_mul(mult).min(RESTART_MAX)
}

#[derive(Debug, PartialEq)]
pub enum ExitDecision {
    Retry(Duration),
    GiveUp,
}

/// Failure bookkeeping for the auto-restart. Pure: time comes in as `Instant` parameters.
#[derive(Debug, Default)]
pub struct Supervisor {
    failures: VecDeque<Instant>,
    started_at: Option<Instant>,
    restart_count: u32,
}

impl Supervisor {
    pub fn on_started(&mut self, now: Instant) {
        self.started_at = Some(now);
    }

    /// Record an abnormal exit at `now` and decide what to do next.
    pub fn on_abnormal_exit(&mut self, now: Instant) -> ExitDecision {
        if let Some(t) = self.started_at.take() {
            if now.saturating_duration_since(t) >= HEALTHY_AFTER {
                self.failures.clear();
            }
        }
        self.failures.retain(|t| now.saturating_duration_since(*t) <= FAILURE_WINDOW);
        self.failures.push_back(now);
        if self.failures.len() > MAX_FAILURES {
            ExitDecision::GiveUp
        } else {
            ExitDecision::Retry(backoff_delay(self.failures.len() - 1))
        }
    }

    pub fn failure_count(&self) -> usize {
        self.failures.len()
    }

    pub fn restart_count(&self) -> u32 {
        self.restart_count
    }

    pub fn note_restart(&mut self) {
        self.restart_count += 1;
    }

    /// A user-driven (re)start or stop starts from a clean slate.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Human-readable exit reason from the sidecar's `Terminated` payload.
pub fn describe_exit(code: Option<i32>, signal: Option<i32>) -> String {
    match (code, signal) {
        (Some(c), Some(sg)) => format!("exit code {c}, signal {sg}"),
        (Some(c), None) => format!("exit code {c}"),
        (None, Some(sg)) => format!("signal {sg}"),
        (None, None) => "unknown exit".to_string(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum RunState {
    Stopped,
    Running,
    /// Exited abnormally; a restart is scheduled.
    Restarting,
    Error,
    /// A center already runs on our port (bantou-center, form (b)): none is started, the desktop connects to that one
    /// (design 2.8.4 / #32).
    Attached,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CenterStatus {
    state: RunState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Automatic restarts performed since the last user-driven start.
    restart_count: u32,
    /// Reason of the last unintended exit (exit code / signal).
    #[serde(skip_serializing_if = "Option::is_none")]
    last_exit: Option<String>,
    /// The center could not listen (address / port unusable), judged from its log. The dialog then
    /// shows the same IP status as for a vanished IP.
    bind_failed: bool,
    logs: Vec<String>,
}

/// What holds our port before a start (docs/design/center-graphql-server.md 2.8.4).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PortState {
    /// Nothing listens: start our center.
    Free,
    /// A center answers there: start none, connect to it.
    Center,
    /// Another program holds it: start none, say why.
    Other,
}

/// While attached, the port is looked at this often.
const ATTACH_POLL: Duration = Duration::from_secs(5);
/// Only a center found when the app started, and gone within this long after, is replaced by our own: that is a
/// center left over from an earlier run of this app (it ends by itself once it sees its parent is gone; 2 s plus its
/// shutdown of up to 10 s). A center that goes away any later (bantou-center stopped from its menu bar, an update)
/// is never replaced: the desktop cannot tell the two apart from what a center says about itself, and taking
/// bantou-center's port would silently turn the server center into a desktop one.
const ATTACH_STARTUP_WINDOW: Duration = Duration::from_secs(20);

/// Where a start comes from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StartOrigin {
    /// The app just started (`autostart`).
    Startup,
    /// A settings save, or the restart after our own center ended.
    Later,
}

/// What the watcher of an attached center does when it finds the port free (see `ATTACH_STARTUP_WINDOW`).
pub fn start_own_when_gone(origin: StartOrigin, since_attach: Duration) -> bool {
    origin == StartOrigin::Startup && since_attach < ATTACH_STARTUP_WINDOW
}

/// Whether a save has something to stop although no center of ours runs: attached to another center, or waiting for a
/// scheduled restart, and the new settings say "off". Without this the watcher / the restart would outlive the switch.
pub fn stop_without_child(state_is_pending: bool, enabled: bool) -> bool {
    state_is_pending && !enabled
}

/// Why a save is refused while attached: it would start a second center on another port next to the one we are
/// connected to (both use the same state dir). None: the save is fine. `attached_port`: the port of the center we
/// are attached to (None: not attached).
pub fn refuse_port_change(attached_port: Option<u32>, new: &CenterSettings) -> Option<String> {
    let port = attached_port?;
    (new.enabled && new.port != port).then(|| {
        format!("今は port {port} の center（bantou-center）につないでいるので、port は変えられない（別の port で center が 2 つ動いてしまう）。先に bantou-center を止めるか、「center を起動する」を OFF にする")
    })
}

/// The reason shown while attached and the center is gone.
pub fn attached_gone_message(port: u32) -> String {
    format!("つないでいた center が居ない（port {port} は空き）。この app の center を使うなら、この app を起動し直す。bantou-center を使うなら、bantou-center.app を起動する")
}

/// Set while the desktop is connected to a center it did not start (`RunState::Attached`).
static ATTACHED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether the center on our port is one this app did not start (it does not know our launcher key, and may not know our token).
pub(crate) fn attached() -> bool {
    ATTACHED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Whether the answer to a GraphQL request without a key is a center's: 401 with `www-authenticate: Bearer`
/// (the same test as the center's own `port-check.ts`).
pub fn classify_answer(status: u16, www_authenticate: Option<&str>) -> PortState {
    if status == 401 && www_authenticate.is_some_and(|v| v.starts_with("Bearer")) {
        PortState::Center
    } else {
        PortState::Other
    }
}

/// Look at `port` on this machine: free, a center, or another program.
pub(crate) async fn port_state(client: &reqwest::Client, port: u32) -> PortState {
    let res = client
        .post(format!("http://127.0.0.1:{port}/graphql"))
        .header("content-type", "application/json")
        .body(r#"{"query":"{ __typename }"}"#)
        .timeout(Duration::from_secs(3))
        .send()
        .await;
    match res {
        Ok(r) => classify_answer(r.status().as_u16(), r.headers().get("www-authenticate").and_then(|v| v.to_str().ok())),
        // Refused: nothing listens. Anything else (it accepted but did not answer in time, …) is a program that is not a center.
        Err(e) if e.is_connect() && !e.is_timeout() => PortState::Free,
        Err(_) => PortState::Other,
    }
}

/// The reason shown when another program holds the port (design 2.8.3: which port, who, what to do next).
pub fn port_in_use_message(port: u32) -> String {
    format!("port {port} は使用中で center を起動できない: 他の program が使っている（center ではない応答）。その program を止める")
}

/// Whether the center's log says it could not listen (node's `listen EADDRINUSE` etc.).
pub fn looks_like_bind_failure<'a>(logs: impl IntoIterator<Item = &'a str>) -> bool {
    logs.into_iter().any(|l| ["EADDRNOTAVAIL", "EADDRINUSE", "EACCES"].iter().any(|c| l.contains(c)))
}

struct Inner {
    state: RunState,
    child: Option<CommandChild>,
    /// Settings the running process was started with.
    started_with: Option<CenterSettings>,
    pid: Option<u32>,
    error: Option<String>,
    logs: VecDeque<String>,
    /// Bumped per spawn so a late `Terminated` of an old process is ignored.
    generation: u64,
    /// Set while we are the ones ending the process (exit is then not an error).
    stopping: bool,
    /// Bumped on every stop; a scheduled restart only fires if it still holds the epoch it was
    /// scheduled with (so stop / settings change / app exit cancel it).
    epoch: u64,
    /// Settings to restart with after an abnormal exit.
    desired: Option<CenterSettings>,
    sup: Supervisor,
    last_exit: Option<String>,
    /// The last start found another program on the port (shown like a failed listen).
    port_busy: bool,
}

/// What the `Terminated` handler decided.
#[derive(Debug, PartialEq)]
enum TermOutcome {
    /// Old generation: not ours any more.
    Ignored,
    /// We stopped it on purpose.
    Stopped,
    /// Abnormal: restart after `delay` unless `epoch` is superseded.
    Retry { epoch: u64, delay: Duration },
    /// Too many abnormal exits: stay down with an error.
    GaveUp,
}

impl Inner {
    fn new() -> Self {
        Inner {
            state: RunState::Stopped,
            child: None,
            started_with: None,
            pid: None,
            error: None,
            logs: VecDeque::new(),
            generation: 0,
            stopping: false,
            epoch: 0,
            desired: None,
            sup: Supervisor::default(),
            last_exit: None,
            port_busy: false,
        }
    }

    fn on_terminated(&mut self, generation: u64, code: Option<i32>, signal: Option<i32>, now: Instant) -> TermOutcome {
        if self.generation != generation {
            return TermOutcome::Ignored;
        }
        // Our sidecar is gone: another process may listen on the same port now, so the launcher key goes nowhere
        // until we start it again (start_locked records the URL again).
        crate::center_mcp::set_launcher_url(None);
        self.child = None;
        self.started_with = None;
        self.pid = None;
        if self.stopping {
            self.state = RunState::Stopped;
            return TermOutcome::Stopped;
        }
        let reason = describe_exit(code, signal);
        self.last_exit = Some(reason.clone());
        match self.sup.on_abnormal_exit(now) {
            ExitDecision::Retry(delay) => {
                self.state = RunState::Restarting;
                self.error = None;
                TermOutcome::Retry { epoch: self.epoch, delay }
            }
            ExitDecision::GiveUp => {
                self.state = RunState::Error;
                let tail: Vec<&str> = self
                    .logs
                    .iter()
                    .map(String::as_str)
                    .filter(|l| !l.is_empty())
                    .rev()
                    .take(ERROR_TAIL_LINES)
                    .collect();
                let mut msg = format!(
                    "center が {} 回異常終了したため自動再起動を停止 ({} 分以内)。最終: {reason}",
                    self.sup.failure_count(),
                    FAILURE_WINDOW.as_secs() / 60
                );
                if !tail.is_empty() {
                    msg.push_str("\n直近ログ:\n");
                    msg.push_str(&tail.into_iter().rev().collect::<Vec<_>>().join("\n"));
                }
                self.error = Some(msg);
                TermOutcome::GaveUp
            }
        }
    }
}

pub struct Center {
    inner: Mutex<Inner>,
    /// Serialises start / stop / restart.
    lifecycle: tokio::sync::Mutex<()>,
}

impl Default for Center {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner::new()),
            lifecycle: tokio::sync::Mutex::new(()),
        }
    }
}

fn push_log(inner: &mut Inner, line: String) {
    if inner.logs.len() >= LOG_LINES {
        inner.logs.pop_front();
    }
    inner.logs.push_back(line);
}

impl Center {
    fn status(&self) -> CenterStatus {
        let g = self.inner.lock().unwrap();
        let failed_state = matches!(g.state, RunState::Restarting | RunState::Error);
        CenterStatus {
            bind_failed: failed_state && (g.port_busy || looks_like_bind_failure(g.logs.iter().map(String::as_str))),
            state: g.state,
            pid: g.pid,
            error: g.error.clone(),
            restart_count: g.sup.restart_count(),
            last_exit: g.last_exit.clone(),
            logs: g.logs.iter().cloned().collect(),
        }
    }

    /// The port of the center we are attached to (None: not attached).
    fn attached_port(&self) -> Option<u32> {
        let g = self.inner.lock().unwrap();
        if g.state == RunState::Attached { g.desired.as_ref().map(|s| s.port) } else { None }
    }

    fn set_error(&self, msg: String) {
        let mut g = self.inner.lock().unwrap();
        g.state = RunState::Error;
        g.error = Some(msg);
    }

    /// Wait until the process is gone (its `Terminated` event clears `child`).
    async fn wait_gone(&self, limit: Duration) -> bool {
        let mut waited = Duration::ZERO;
        while waited < limit {
            if self.inner.lock().unwrap().child.is_none() {
                return true;
            }
            tokio::time::sleep(POLL).await;
            waited += POLL;
        }
        self.inner.lock().unwrap().child.is_none()
    }

    async fn stop_locked(&self) {
        crate::center_mcp::set_launcher_url(None);
        ATTACHED.store(false, std::sync::atomic::Ordering::SeqCst);
        let pid = {
            let mut g = self.inner.lock().unwrap();
            // Cancels any scheduled restart, whether or not a process is alive.
            g.epoch += 1;
            g.desired = None;
            if g.child.is_none() {
                if matches!(g.state, RunState::Restarting | RunState::Attached) {
                    g.state = RunState::Stopped;
                }
                return;
            }
            g.stopping = true;
            g.pid
        };
        // SIGTERM first: the center stops its own remote-control children.
        let termed = pid.map(terminate).unwrap_or(false);
        if termed && self.wait_gone(STOP_GRACE).await {
            return;
        }
        // Fallback (and non-unix): `CommandChild::kill()` is SIGKILL.
        let child = {
            let mut g = self.inner.lock().unwrap();
            g.state = RunState::Stopped;
            g.pid = None;
            g.started_with = None;
            g.child.take()
        };
        if let Some(c) = child {
            let _ = c.kill();
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    pub async fn stop(&self) {
        let _l = self.lifecycle.lock().await;
        self.stop_locked().await;
    }

    fn refresh_config(&self, app: &tauri::AppHandle, s: &CenterSettings) -> Result<(), String> {
        let path = config_path(app)?;
        let home = app.path().home_dir().map_err(|e| format!("HOME を解決できない: {e}"))?;
        write_config(s, &path, &home)
    }

    fn start_locked(&self, app: &tauri::AppHandle, s: &CenterSettings) -> Result<(), String> {
        let path = config_path(app)?;
        let home = app.path().home_dir().map_err(|e| format!("HOME を解決できない: {e}"))?;
        write_config(s, &path, &home)?;
        let cmd = app
            .shell()
            .sidecar(SIDECAR_NAME)
            .map_err(|e| e.to_string())?
            .args(sidecar_args(&path))
            // the center counts calls carrying this key as from the place that started it (center_mcp::launcher_key)
            .env(crate::center_mcp::LAUNCHER_KEY_ENV, crate::center_mcp::launcher_key());
        let (mut rx, child) = cmd.spawn().map_err(|e| e.to_string())?;
        crate::center_mcp::set_launcher_url(Some(crate::center_mcp::sidecar_url(s.port)));
        let generation = {
            let mut g = self.inner.lock().unwrap();
            g.generation += 1;
            g.pid = Some(child.pid());
            g.child = Some(child);
            g.started_with = Some(s.clone());
            g.desired = Some(s.clone());
            g.sup.on_started(Instant::now());
            g.port_busy = false;
            g.state = RunState::Running;
            g.error = None;
            g.stopping = false;
            g.logs.clear();
            g.generation
        };
        let _ = app.emit(CENTER_RUNNING_EVENT, "running");
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(ev) = rx.recv().await {
                let center = handle.state::<Center>();
                let retry = {
                    let mut g = center.inner.lock().unwrap();
                    match ev {
                        CommandEvent::Stdout(b) | CommandEvent::Stderr(b) => {
                            push_log(&mut g, String::from_utf8_lossy(&b).trim_end().to_string());
                            None
                        }
                        CommandEvent::Error(e) => {
                            push_log(&mut g, format!("[error] {e}"));
                            None
                        }
                        CommandEvent::Terminated(p) => {
                            match g.on_terminated(generation, p.code, p.signal, Instant::now()) {
                                TermOutcome::Retry { epoch, delay } => Some((epoch, delay)),
                                _ => None,
                            }
                        }
                        _ => None,
                    }
                };
                if let Some((epoch, delay)) = retry {
                    let h = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        h.state::<Center>().restart_after(&h, epoch, delay).await;
                    });
                }
            }
        });
        Ok(())
    }

    /// Scheduled restart after an abnormal exit. Does nothing if a stop / settings change /
    /// app exit bumped the epoch meanwhile.
    async fn restart_after(&self, app: &tauri::AppHandle, epoch: u64, delay: Duration) {
        tokio::time::sleep(delay).await;
        let _l = self.lifecycle.lock().await;
        let settings = {
            let mut g = self.inner.lock().unwrap();
            if g.epoch != epoch || g.state != RunState::Restarting {
                return;
            }
            let Some(s) = g.desired.clone() else { return };
            g.sup.note_restart();
            s
        };
        self.start_checked(app, &settings, "自動再起動に失敗: ", StartOrigin::Later).await;
    }

    /// Start our center unless something already holds the port (design 2.8.4): a center there is connected to
    /// instead (no second center on this Mac, #32), another program is an error. Called with `lifecycle` held.
    /// The center's own check before it listens stays the last guard for a port taken between this look and the start.
    async fn start_checked(&self, app: &tauri::AppHandle, s: &CenterSettings, error_prefix: &str, origin: StartOrigin) {
        let client = app.state::<crate::center_graphql::GraphqlFetches>().client.clone();
        match port_state(&client, s.port).await {
            PortState::Free => {
                if let Err(e) = self.start_locked(app, s) {
                    self.set_error(format!("{error_prefix}{e}"));
                }
            }
            PortState::Center => self.attach(app, s, origin),
            PortState::Other => self.port_busy(app, s),
        }
    }

    /// Something that is not a center holds the port (a center that did not answer in time, an old center without
    /// GraphQL that is still ending, another program): try again with the same backoff as after a failed start, and
    /// stay down with the reason only once that gave up.
    fn port_busy(&self, app: &tauri::AppHandle, s: &CenterSettings) {
        let msg = port_in_use_message(s.port);
        log::warn!("{msg}");
        let retry = {
            let mut g = self.inner.lock().unwrap();
            push_log(&mut g, msg.clone());
            g.port_busy = true;
            g.desired = Some(s.clone());
            g.last_exit = Some(format!("port {} は使用中", s.port));
            match g.sup.on_abnormal_exit(Instant::now()) {
                ExitDecision::Retry(delay) => {
                    g.state = RunState::Restarting;
                    g.error = None;
                    Some((g.epoch, delay))
                }
                ExitDecision::GiveUp => {
                    g.state = RunState::Error;
                    g.error = Some(msg);
                    None
                }
            }
        };
        if let Some((epoch, delay)) = retry {
            let h = app.clone();
            tauri::async_runtime::spawn(async move {
                h.state::<Center>().restart_after(&h, epoch, delay).await;
            });
        }
    }

    /// A center already runs on our port: start none and connect to it.
    fn attach(&self, app: &tauri::AppHandle, s: &CenterSettings, origin: StartOrigin) {
        let line = format!("port {} で既に center が動いている: 起動せず、その center につなぐ", s.port);
        log::info!("{line}");
        let epoch = {
            let mut g = self.inner.lock().unwrap();
            g.state = RunState::Attached;
            g.error = None;
            g.pid = None;
            g.started_with = None;
            g.desired = Some(s.clone());
            g.port_busy = false;
            push_log(&mut g, line);
            g.epoch
        };
        ATTACHED.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = app.emit(CENTER_RUNNING_EVENT, "attached");
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            handle.state::<Center>().watch_attached(&handle, epoch, origin).await;
        });
    }

    /// The reason shown while attached (None: the center answers us). Nothing when no longer attached with `epoch`.
    fn set_attached_note(&self, epoch: u64, note: Option<String>) {
        let mut g = self.inner.lock().unwrap();
        if g.epoch == epoch && g.state == RunState::Attached {
            g.error = note;
        }
    }

    /// While attached: keep the state honest. The center answers us: no note. It refuses us, does not answer, or is
    /// gone: the reason is shown (the state is then not a success). Our own center is started in its place only for a
    /// center found at the app's start that went away right after (`start_own_when_gone`). Ends when a stop / settings
    /// change bumped the epoch.
    async fn watch_attached(&self, app: &tauri::AppHandle, epoch: u64, origin: StartOrigin) {
        let client = app.state::<crate::center_graphql::GraphqlFetches>().client.clone();
        let since = Instant::now();
        let mut first = true;
        loop {
            // The first look comes at once (does the center take our token or a key?), the later ones every `ATTACH_POLL`.
            if !first {
                tokio::time::sleep(ATTACH_POLL).await;
            }
            first = false;
            let port = {
                let _l = self.lifecycle.lock().await;
                let desired = {
                    let g = self.inner.lock().unwrap();
                    if g.epoch != epoch || g.state != RunState::Attached {
                        return;
                    }
                    g.desired.clone()
                };
                let Some(s) = desired else { return };
                match port_state(&client, s.port).await {
                    PortState::Center => s.port,
                    PortState::Other => {
                        self.set_attached_note(epoch, Some(format!("port {} の center が応答しない", s.port)));
                        continue;
                    }
                    PortState::Free => {
                        if start_own_when_gone(origin, since.elapsed()) {
                            log::info!("起動時に見つけた port {} の center が居なくなった（前の起動の残り）: 自分の center を起動する", s.port);
                            ATTACHED.store(false, std::sync::atomic::Ordering::SeqCst);
                            if let Err(e) = self.start_locked(app, &s) {
                                self.set_error(e);
                            }
                            return;
                        }
                        self.set_attached_note(epoch, Some(attached_gone_message(s.port)));
                        continue;
                    }
                }
            };
            // In the startup window only the port is watched: the check below can take longer than the window, and a
            // leftover center that ends meanwhile must be seen in time.
            if start_own_when_gone(origin, since.elapsed()) {
                continue;
            }
            // Outside the lifecycle lock (this can take the probe's timeout): does it answer us, with our token or a key?
            let conn = crate::center_mcp::check_connection(app, false).await;
            let note = (!conn.is_connected()).then(|| format!("port {port} の center につながらない: {}", conn.reason().unwrap_or("理由不明")));
            self.set_attached_note(epoch, note);
        }
    }

    /// Stop whatever runs, then start again if `s.enabled`. A running center that was
    /// started with equivalent settings is left alone.
    pub async fn apply(&self, app: &tauri::AppHandle, s: &CenterSettings) {
        self.apply_from(app, s, StartOrigin::Later).await;
    }

    async fn apply_from(&self, app: &tauri::AppHandle, s: &CenterSettings, origin: StartOrigin) {
        let _l = self.lifecycle.lock().await;
        let running_with = {
            let g = self.inner.lock().unwrap();
            if g.child.is_some() { g.started_with.clone() } else { None }
        };
        let pending = {
            let g = self.inner.lock().unwrap();
            g.child.is_none() && matches!(g.state, RunState::Attached | RunState::Restarting)
        };
        if stop_without_child(pending, s.enabled) {
            // Off while attached / while a restart is scheduled: end the watcher and the scheduled restart too.
            self.stop_locked().await;
            return;
        }
        if !needs_restart(running_with.as_ref(), s) {
            // No restart, but the center re-reads center.json whenever it starts a session:
            // keep the file in step with the saved settings.
            if running_with.is_some() {
                if let Err(e) = self.refresh_config(app, s) {
                    self.set_error(format!("center.json の更新に失敗: {e}"));
                }
            }
            return;
        }
        self.stop_locked().await;
        {
            // User-driven: start from a clean failure history.
            let mut g = self.inner.lock().unwrap();
            g.sup.reset();
            g.last_exit = None;
        }
        if !s.enabled {
            return;
        }
        self.start_checked(app, s, "", origin).await;
    }
}

/// SIGTERM via `kill(1)`; returns whether the signal was sent.
#[cfg(unix)]
fn terminate(pid: u32) -> bool {
    std::process::Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn terminate(_pid: u32) -> bool {
    false
}

/// Stored settings, with a token guaranteed: when none is stored a fresh one is minted and saved
/// (so the snippets the user copies stay valid across restarts).
pub(crate) fn load_settings(app: &tauri::AppHandle) -> CmdResult<CenterSettings> {
    let store = app.store(SETTINGS_FILE).map_err(CommandError::other)?;
    // A stored value that no longer parses falls back to the defaults.
    let stored: CenterSettings = store
        .get(CENTER_KEY)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let (mut s, minted) = ensure_token(stored);
    // A saved remote url from an older version (`//mcp`, `/mcp/`) is repaired and written back.
    let repaired = repair_remote_url(&mut s) | tidy_server(&mut s) | migrate_remote(&mut s);
    // A saved IP is kept as is, even when this machine no longer has it (the settings dialog
    // reports that and the user chooses; see `center_ip_status`).
    if minted || repaired {
        store.set(CENTER_KEY, serde_json::to_value(&s).map_err(CommandError::other)?);
        // A failed write-back is not fatal: the migrated settings in memory are used and the next load repeats it.
        if let Err(e) = store.save() {
            eprintln!("center settings: write-back of repaired/migrated settings failed: {e}");
        }
    }
    Ok(s)
}

/// Normalizes the saved remote url in place; whether it changed.
fn repair_remote_url(s: &mut CenterSettings) -> bool {
    let Some(r) = &mut s.remote else { return false };
    let fixed = crate::center_mcp::normalize_remote(&r.url);
    if fixed == r.url {
        return false;
    }
    r.url = fixed;
    true
}

/// Trims the typed server token (blank: none), in place; whether it changed.
fn tidy_server(s: &mut CenterSettings) -> bool {
    let Some(v) = &mut s.server else { return false };
    let fixed = v.token.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    if fixed == v.token {
        return false;
    }
    v.token = fixed;
    true
}

/// Moves an old `remote` into `server` (port omitted when 7910, token kept) and drops `remote`, but only when the
/// connection stays the same: scheme http, host an IP, path `/mcp` (after `normalize_remote`), no query.
/// Anything else (https, another path, a query, a host name) stays as `remote`, and so does everything when a
/// `server` already exists. Whether it changed.
fn migrate_remote(s: &mut CenterSettings) -> bool {
    if s.server.is_some() {
        return false;
    }
    let Some(r) = &s.remote else { return false };
    let Ok(u) = reqwest::Url::parse(&crate::center_mcp::normalize_remote(&r.url)) else { return false };
    if u.scheme() != "http" || u.path() != "/mcp" || u.query().is_some() {
        return false;
    }
    let host = u.host_str().map(|h| h.trim_start_matches('[').trim_end_matches(']')).unwrap_or("");
    let Ok(ip) = host.parse::<std::net::IpAddr>() else { return false };
    let host = ip.to_string();
    let port = u.port_or_known_default().filter(|p| u32::from(*p) != DEFAULT_PORT).map(u32::from);
    let token = r.token.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);
    s.server = Some(CenterServer { host, port, token });
    s.remote = None;
    true
}

/// One-line reason logged when autostart does nothing. `path` is the resolved settings store.
fn autostart_skip_message(path: &str, loaded: Result<&CenterSettings, &str>) -> String {
    match loaded {
        Err(e) => format!("center autostart skipped: cannot read settings ({path}): {e}"),
        Ok(_) => format!("center autostart skipped: center.enabled=false in settings ({path})"),
    }
}

/// Called from `setup`: start the sidecar if enabled.
pub fn autostart(app: &tauri::AppHandle) {
    let store_path = app
        .path()
        .app_data_dir()
        .map(|d| d.join(SETTINGS_FILE).display().to_string())
        .unwrap_or_else(|e| format!("{SETTINGS_FILE} (app data dir unresolved: {e})"));
    let s = match load_settings(app) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{}", autostart_skip_message(&store_path, Err(&e.to_string())));
            return;
        }
    };
    if !s.enabled {
        eprintln!("{}", autostart_skip_message(&store_path, Ok(&s)));
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        handle.state::<Center>().apply_from(&handle, &s, StartOrigin::Startup).await;
    });
}

/// Stored settings for the dialog. With no IP saved, `bind` shows the default IP (it is stored when
/// the dialog saves).
#[tauri::command]
pub fn center_get_settings(app: tauri::AppHandle) -> CmdResult<CenterSettings> {
    let mut s = load_settings(&app)?;
    s.bind = crate::center_snippet::resolve_bind(&s.bind, &crate::center_snippet::local_ips());
    Ok(s)
}

/// The saved IP checked against this machine's addresses now (see `center_snippet::ip_status`).
#[tauri::command]
pub fn center_ip_status(app: tauri::AppHandle) -> CmdResult<crate::center_snippet::IpStatus> {
    let s = load_settings(&app)?;
    Ok(crate::center_snippet::ip_status(&s.bind, &crate::center_snippet::local_ips()))
}

#[tauri::command]
pub async fn center_set_settings(
    app: tauri::AppHandle,
    settings: CenterSettings,
) -> CmdResult<CenterSettings> {
    let (s, _) = ensure_token(validate_settings(settings).map_err(CommandError::Other)?);
    if let Some(reason) = refuse_port_change(app.state::<Center>().attached_port(), &s) {
        return Err(CommandError::Other(reason));
    }
    // A save is the user trying again: a key refused a moment ago is asked for again at once.
    crate::center_key::forget_failures();
    let store = app.store(SETTINGS_FILE).map_err(CommandError::other)?;
    store.set(CENTER_KEY, serde_json::to_value(&s).map_err(CommandError::other)?);
    store.save().map_err(CommandError::other)?;
    app.state::<Center>().apply(&app, &s).await;
    Ok(s)
}

/// Mint a new token, store it (nothing else in the settings changes) and restart a running
/// center with it. Returns the new token.
#[tauri::command]
pub async fn center_regenerate_token(app: tauri::AppHandle) -> CmdResult<String> {
    let mut s = load_settings(&app)?;
    s.token = mint_token();
    let store = app.store(SETTINGS_FILE).map_err(CommandError::other)?;
    store.set(CENTER_KEY, serde_json::to_value(&s).map_err(CommandError::other)?);
    store.save().map_err(CommandError::other)?;
    app.state::<Center>().apply(&app, &s).await;
    Ok(s.token)
}

#[tauri::command]
pub fn center_status(center: tauri::State<'_, Center>) -> CenterStatus {
    center.status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_skip_message_has_path_and_reason() {
        let s = CenterSettings::default();
        let m = autostart_skip_message("/d/settings.json", Ok(&s));
        assert!(m.contains("/d/settings.json") && m.contains("enabled=false"));
        let m = autostart_skip_message("/d/settings.json", Err("boom"));
        assert!(m.contains("/d/settings.json") && m.contains("cannot read settings") && m.contains("boom"));
    }

    #[test]
    fn defaults() {
        let s = CenterSettings::default();
        assert!(!s.enabled);
        assert_eq!(s.port, 7910);
        assert_eq!(s.bind, "");
        assert_eq!(s.workspace, "~/.bantou");
        assert!(validate_settings(s).is_ok());
    }

    #[test]
    fn partial_json_uses_defaults() {
        let s: CenterSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(s.enabled);
        assert_eq!(s.port, 7910);
    }

    #[test]
    fn rejects_bad_port_bind_and_remote() {
        let ok = CenterSettings::default();
        for port in [0, 65536] {
            assert!(validate_settings(CenterSettings { port, ..ok.clone() }).is_err());
        }
        assert!(validate_settings(CenterSettings { bind: "a b".into(), ..ok.clone() }).is_err());
        // empty = nothing saved (the default IP applies)
        assert_eq!(validate_settings(CenterSettings { bind: " ".into(), ..ok.clone() }).unwrap().bind, "");
        let remote = |url: &str, token: Option<&str>| CenterSettings {
            remote: Some(CenterRemote { url: url.into(), token: token.map(str::to_string) }),
            ..ok.clone()
        };
        assert!(validate_settings(remote("ftp://x", None)).is_err());
        // a blank token means "none"; the url is trimmed
        let s = validate_settings(remote(" http://h:1/mcp ", Some("  "))).unwrap();
        assert_eq!(s.remote, Some(CenterRemote { url: "http://h:1/mcp".into(), token: None }));
    }

    #[test]
    fn saving_a_remote_stores_the_canonical_url() {
        let save = |u: &str| {
            let s = CenterSettings { remote: Some(CenterRemote { url: u.into(), token: None }), ..Default::default() };
            validate_settings(s).unwrap().remote.unwrap().url
        };
        for u in ["http://h:7910", "http://h:7910/", "http://h:7910//mcp", "http://h:7910/mcp/", " http://h:7910//mcp/ "] {
            assert_eq!(save(u), "http://h:7910/mcp", "{u}");
        }
    }

    #[test]
    fn a_broken_stored_remote_url_is_repaired_on_load() {
        let mut s: CenterSettings =
            serde_json::from_str(r#"{"remote":{"url":"http://h:7910//mcp","token":"abcdefghijkl"}}"#).unwrap();
        assert!(repair_remote_url(&mut s));
        assert_eq!(s.remote.as_ref().unwrap().url, "http://h:7910/mcp");
        assert_eq!(s.remote.as_ref().unwrap().token.as_deref(), Some("abcdefghijkl"));
        // already canonical, or no remote: nothing to write back
        assert!(!repair_remote_url(&mut s));
        assert!(!repair_remote_url(&mut CenterSettings::default()));
    }

    #[test]
    fn token_validation_and_minting() {
        let with = |t: &str| validate_settings(CenterSettings { token: t.into(), ..Default::default() });
        // empty is allowed here (it is minted on load); non-empty must reach the minimum
        assert!(with("").is_ok());
        assert!(with(&"x".repeat(MIN_TOKEN_LEN - 1)).is_err());
        assert!(with(&"x".repeat(MIN_TOKEN_LEN)).is_ok());

        let t = mint_token();
        assert_eq!(t.len(), 32);
        assert!(t.chars().all(|c| c.is_ascii_alphanumeric()), "{t}");
        let many: std::collections::HashSet<String> = (0..50).map(|_| mint_token()).collect();
        assert_eq!(many.len(), 50);
    }

    #[test]
    fn ensure_token_mints_only_when_missing_or_short() {
        let (s, minted) = ensure_token(CenterSettings::default());
        assert!(minted && s.token.len() == 32);
        let (kept, minted) = ensure_token(s.clone());
        assert!(!minted);
        assert_eq!(kept.token, s.token);
        let (s2, minted) = ensure_token(CenterSettings { token: "short".into(), ..Default::default() });
        assert!(minted && s2.token != "short");
    }

    #[test]
    fn old_remote_url_key_is_dropped_on_read() {
        let s: CenterSettings =
            serde_json::from_str(r#"{"enabled":true,"remoteUrl":"http://old:7910","token":"abcdefghijkl"}"#).unwrap();
        assert_eq!(s.remote, None);
        assert!(!serde_json::to_string(&s).unwrap().contains("remoteUrl"));
    }

    #[test]
    fn old_connect_host_key_is_dropped_on_read() {
        let old: CenterSettings =
            serde_json::from_str(r#"{"bind":"0.0.0.0","connectHost":"192.168.1.204","token":"abcdefghijkl"}"#).unwrap();
        // no migration: the saved bind is read as is
        assert_eq!(old.bind, "0.0.0.0");
        assert!(!serde_json::to_string(&old).unwrap().contains("connectHost"));
    }

    #[test]
    fn bind_failure_is_read_from_the_log() {
        assert!(looks_like_bind_failure(["x", "Error: listen EADDRINUSE: address already in use 0.0.0.0:7910"]));
        assert!(looks_like_bind_failure(["listen EADDRNOTAVAIL: address not available 192.168.1.50:7910"]));
        assert!(!looks_like_bind_failure(["MCP http 待受: http://0.0.0.0:7910/mcp"]));
        assert!(!looks_like_bind_failure([]));
    }

    #[test]
    fn config_json_writes_token_only_when_set() {
        let s = CenterSettings { token: "abcdefghijkl".into(), ..Default::default() };
        assert_eq!(build_config(&s, Path::new("/h"))["token"], "abcdefghijkl");
        assert!(build_config(&CenterSettings::default(), Path::new("/h")).get("token").is_none());
    }

    #[test]
    fn workspace_validation() {
        let with = |w: &str| validate_settings(CenterSettings { workspace: w.into(), ..Default::default() });
        assert_eq!(with(" /a/ws ").unwrap().workspace, "/a/ws");
        assert_eq!(with("~/x").unwrap().workspace, "~/x");
        assert_eq!(with("~").unwrap().workspace, "~");
        // blank means the default
        assert_eq!(with("  ").unwrap().workspace, "~/.bantou");
        assert!(with("rel/path").is_err());
        assert!(with("~other/x").is_err());
    }

    #[test]
    fn resolves_workspace_against_home() {
        let h = Path::new("/home/u");
        assert_eq!(resolve_workspace("~/.bantou", h), PathBuf::from("/home/u/.bantou"));
        assert_eq!(resolve_workspace("~", h), PathBuf::from("/home/u"));
        assert_eq!(resolve_workspace("/w/x", h), PathBuf::from("/w/x"));
    }

    #[test]
    fn config_json_writes_claude_path_only_when_set() {
        let s = CenterSettings { claude_path: Some("/opt/claude".into()), ..Default::default() };
        assert_eq!(build_config(&s, Path::new("/h"))["remoteControl"], serde_json::json!({ "claude": "/opt/claude" }));
        assert_eq!(build_config(&CenterSettings::default(), Path::new("/h"))["remoteControl"], serde_json::json!({}));
    }

    #[test]
    fn claude_path_validation() {
        let with = |p: &str| validate_settings(CenterSettings { claude_path: Some(p.into()), ..Default::default() });
        assert!(with("claude").is_err());
        assert!(with("./claude").is_err());
        assert_eq!(with(" /a/claude ").unwrap().claude_path.as_deref(), Some("/a/claude"));
        // empty / blank means unset
        assert_eq!(with("  ").unwrap().claude_path, None);
    }

    #[test]
    fn config_json_has_the_workspace_and_no_projects() {
        let s = CenterSettings { workspace: "~/.bantou".into(), ..Default::default() };
        assert_eq!(
            build_config(&s, Path::new("/home/u")),
            serde_json::json!({
                "port": 7910,
                "workspace": "/home/u/.bantou",
                "remoteControl": {},
            })
        );
        let s = CenterSettings { workspace: "/w/x".into(), ..Default::default() };
        let v = build_config(&s, Path::new("/home/u"));
        assert!(v.get("projects").is_none());
        assert_eq!(v["workspace"], "/w/x");
    }

    #[test]
    fn config_json_names_the_picked_ip_as_public_host() {
        // the center listens on the wildcard, so the picked IP is what it names in the ws URL for launch
        let s = CenterSettings { bind: "192.168.1.50".into(), ..Default::default() };
        assert_eq!(build_config(&s, Path::new("/h"))["publicHost"], "192.168.1.50");
        // nothing picked: the key is absent (the center's schema rejects an empty string)
        assert!(build_config(&CenterSettings::default(), Path::new("/h")).get("publicHost").is_none());
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("bantou-ws-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn write_config_creates_the_workspace_directory() {
        let home = tmp_dir("create");
        let cfg = home.join(".local/share/bantou/center.json");
        let s = CenterSettings::default();
        write_config(&s, &cfg, &home).unwrap();
        assert!(home.join(".bantou").is_dir());
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&cfg).unwrap()).unwrap();
        assert!(v.get("projects").is_none());
        assert_eq!(v["workspace"], home.join(".bantou").to_string_lossy().as_ref());
        // existing directory (with content) is left alone, rewrite is the same
        std::fs::write(home.join(".bantou/keep"), "x").unwrap();
        write_config(&s, &cfg, &home).unwrap();
        assert!(home.join(".bantou/keep").is_file());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn old_projects_and_servers_keys_are_ignored_not_errors() {
        // A settings.json still carrying the removed keys (and whatever else) reads without error;
        // the keys are not part of the settings, so they are never written back.
        let s: CenterSettings = serde_json::from_str(
            r#"{"enabled":true,"workspace":"/w/z","projects":[{"name":"a","path":"/w/a","spawn":"worktree"}],
                "servers":[{"name":"a","broker":"http://h:1"}],"somethingElse":1}"#,
        )
        .unwrap();
        assert!(s.enabled);
        assert_eq!(s.workspace, "/w/z");
        let v = serde_json::to_value(&s).unwrap();
        assert!(v.get("projects").is_none() && v.get("servers").is_none());
        // no workspace stored: the default
        let s: CenterSettings = serde_json::from_str(r#"{"projects":[],"servers":[]}"#).unwrap();
        assert_eq!(s.workspace, "~/.bantou");
        assert!(validate_settings(s).is_ok());
    }

    #[test]
    fn config_json_has_no_servers() {
        assert!(build_config(&CenterSettings::default(), Path::new("/h")).get("servers").is_none());
    }

    #[test]
    fn restart_only_on_effective_change() {
        let on = CenterSettings { enabled: true, workspace: "/x".into(), ..Default::default() };
        // running, identical or remote-only change: no restart
        assert!(!needs_restart(Some(&on), &on));
        let remote = CenterSettings {
            remote: Some(CenterRemote { url: "http://h:1/mcp".into(), token: Some("t".into()) }),
            ..on.clone()
        };
        assert!(!needs_restart(Some(&on), &remote));
        // a new token restarts the center so it picks the token up
        assert!(needs_restart(Some(&on), &CenterSettings { token: "another-token-1".into(), ..on.clone() }));
        // running, effective change: restart
        assert!(needs_restart(Some(&on), &CenterSettings { port: 7911, ..on.clone() }));
        // the picked IP is the center's publicHost, read only at startup: restart
        assert!(needs_restart(Some(&on), &CenterSettings { bind: "192.168.1.50".into(), ..on.clone() }));
        assert!(needs_restart(Some(&on), &CenterSettings { workspace: "/y".into(), ..on.clone() }));
        assert!(needs_restart(Some(&on), &CenterSettings { claude_path: Some("/x/claude".into()), ..on.clone() }));
        // running, disabled: stop
        assert!(needs_restart(Some(&on), &CenterSettings { enabled: false, ..on.clone() }));
        // not running: start only when enabled
        assert!(needs_restart(None, &on));
        assert!(!needs_restart(None, &CenterSettings::default()));
    }

    #[test]
    fn sidecar_args_follow_the_cli_contract() {
        // always every address, whatever IP is picked for the connection settings
        let s = CenterSettings { port: 8000, bind: "192.168.1.50".into(), ..Default::default() };
        assert_eq!(
            sidecar_args(Path::new("/c.json")),
            ["--transport", "http", "--bind", "0.0.0.0", "--config", "/c.json"]
        );
        // the port goes in the config instead (design #35)
        assert_eq!(build_config(&s, Path::new("/home/u"))["port"], 8000);
    }

    #[test]
    fn only_a_401_with_bearer_is_a_center() {
        assert_eq!(classify_answer(401, Some("Bearer")), PortState::Center);
        assert_eq!(classify_answer(401, Some("Bearer realm=\"x\"")), PortState::Center);
        assert_eq!(classify_answer(401, None), PortState::Other);
        assert_eq!(classify_answer(401, Some("Basic")), PortState::Other);
        assert_eq!(classify_answer(200, Some("Bearer")), PortState::Other);
        assert_eq!(classify_answer(404, None), PortState::Other);
    }

    /// A listener that answers every connection with `response` (raw HTTP), and its port.
    fn answering(response: &'static str) -> u32 {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for conn in listener.incoming() {
                let Ok(mut c) = conn else { return };
                let mut buf = [0u8; 2048];
                let _ = c.read(&mut buf);
                let _ = c.write_all(response.as_bytes());
            }
        });
        u32::from(port)
    }

    #[tokio::test]
    async fn the_port_is_free_a_center_or_another_program() {
        crate::ensure_crypto_provider();
        let client = crate::center_graphql::build_client();
        // nothing listens
        let free = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            u32::from(l.local_addr().unwrap().port())
        };
        assert_eq!(port_state(&client, free).await, PortState::Free);
        // a center refuses a request without a key this way
        let center = answering("HTTP/1.1 401 Unauthorized\r\nwww-authenticate: Bearer\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        assert_eq!(port_state(&client, center).await, PortState::Center);
        // anything else that answers is another program
        let other = answering("HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        assert_eq!(port_state(&client, other).await, PortState::Other);
    }

    #[test]
    fn our_own_center_replaces_only_a_center_found_at_startup_that_went_right_away() {
        // left over from an earlier run of this app: found at startup, gone within the window
        assert!(start_own_when_gone(StartOrigin::Startup, Duration::from_secs(5)));
        assert!(start_own_when_gone(StartOrigin::Startup, Duration::from_secs(15)));
        // bantou-center stopped later (menu bar, update): never replaced, however long it stays away
        assert!(!start_own_when_gone(StartOrigin::Startup, ATTACH_STARTUP_WINDOW));
        assert!(!start_own_when_gone(StartOrigin::Startup, Duration::from_secs(3600)));
        // found at a settings save or after our own center ended: never replaced
        assert!(!start_own_when_gone(StartOrigin::Later, Duration::from_secs(1)));
        assert!(attached_gone_message(7910).contains("bantou-center.app"));
    }

    #[test]
    fn switching_off_while_attached_or_waiting_for_a_restart_stops_it() {
        // attached / restart scheduled (no child of ours) and the save says off: stop
        assert!(stop_without_child(true, false));
        // still on: the usual path decides (probe again / keep waiting)
        assert!(!stop_without_child(true, true));
        // nothing pending: nothing extra to stop
        assert!(!stop_without_child(false, false));
        // and the stop ends both states, drops the settings to start with and makes the watcher's epoch stale
        for state in [RunState::Attached, RunState::Restarting] {
            let center = Center::default();
            let before = {
                let mut g = center.inner.lock().unwrap();
                g.state = state;
                g.desired = Some(CenterSettings { enabled: true, ..Default::default() });
                g.epoch
            };
            tauri::async_runtime::block_on(center.stop());
            let g = center.inner.lock().unwrap();
            assert_eq!(g.state, RunState::Stopped);
            assert!(g.desired.is_none());
            assert!(g.epoch > before);
        }
    }

    #[test]
    fn a_port_change_is_refused_only_while_attached_and_on() {
        let with = |enabled: bool, port: u32| CenterSettings { enabled, port, ..Default::default() };
        // attached on 7910: another port would start a second center
        assert!(refuse_port_change(Some(7910), &with(true, 7920)).unwrap().contains("7910"));
        // the same port, or switching off (even with another port typed in), is fine
        assert_eq!(refuse_port_change(Some(7910), &with(true, 7910)), None);
        assert_eq!(refuse_port_change(Some(7910), &with(false, 7920)), None);
        // not attached: any port
        assert_eq!(refuse_port_change(None, &with(true, 7920)), None);
        // the port asked about is the attached center's
        let center = Center::default();
        assert_eq!(center.attached_port(), None);
        {
            let mut g = center.inner.lock().unwrap();
            g.state = RunState::Attached;
            g.desired = Some(with(true, 8000));
        }
        assert_eq!(center.attached_port(), Some(8000));
    }

    #[test]
    fn the_gone_message_names_this_app_first() {
        let m = attached_gone_message(7910);
        assert!(m.find("この app を起動し直す").unwrap() < m.find("bantou-center.app を起動する").unwrap());
    }

    #[test]
    fn a_note_is_kept_only_while_attached_with_the_same_epoch() {
        let center = Center::default();
        {
            let mut g = center.inner.lock().unwrap();
            g.state = RunState::Attached;
            g.epoch = 3;
        }
        center.set_attached_note(3, Some("x".into()));
        assert_eq!(center.status().error.as_deref(), Some("x"));
        // an attached center that does not answer is not a failed listen
        assert!(!center.status().bind_failed);
        center.set_attached_note(2, None);
        assert_eq!(center.status().error.as_deref(), Some("x"));
        center.set_attached_note(3, None);
        assert_eq!(center.status().error, None);
        center.inner.lock().unwrap().state = RunState::Running;
        center.set_attached_note(3, Some("y".into()));
        assert_eq!(center.status().error, None);
    }

    #[test]
    fn a_busy_port_shows_like_a_failed_listen_while_retrying() {
        let center = Center::default();
        {
            let mut g = center.inner.lock().unwrap();
            g.state = RunState::Restarting;
            g.port_busy = true;
        }
        assert!(center.status().bind_failed);
    }

    #[test]
    fn port_in_use_message_names_the_port() {
        assert!(port_in_use_message(7910).contains("port 7910"));
    }

    #[test]
    fn a_server_is_an_ip_and_the_default_port_is_not_kept() {
        let with = |host: &str, port: Option<u32>| CenterSettings { server: Some(CenterServer { host: host.into(), port, token: None }), ..Default::default() };
        let ok = validate_settings(with(" 192.168.1.200 ", Some(7910))).unwrap();
        assert_eq!(ok.server, Some(CenterServer { host: "192.168.1.200".into(), port: None, token: None }));
        assert_eq!(ok.server.as_ref().unwrap().port(), 7910);
        assert_eq!(validate_settings(with("192.168.1.200", Some(8000))).unwrap().server.unwrap().port(), 8000);
        assert_eq!(validate_settings(with("[::1]", None)).unwrap().server.unwrap().host, "::1");
        // an empty IP is "no server"
        assert_eq!(validate_settings(with("  ", None)).unwrap().server, None);
        assert!(validate_settings(with("mac200.local", None)).is_err());
        assert!(validate_settings(with("http://192.168.1.200", None)).is_err());
        assert!(validate_settings(with("192.168.1.200", Some(0))).is_err());
        assert!(validate_settings(with("192.168.1.200", Some(70000))).is_err());
    }

    fn srv(token: Option<&str>) -> CenterSettings {
        CenterSettings { server: Some(CenterServer { host: "10.0.0.1".into(), port: None, token: token.map(str::to_string) }), ..Default::default() }
    }

    #[test]
    fn a_server_token_is_trimmed_and_blank_is_none() {
        assert_eq!(validate_settings(srv(Some("  tok  "))).unwrap().server.unwrap().token.as_deref(), Some("tok"));
        assert_eq!(validate_settings(srv(Some("   "))).unwrap().server.unwrap().token, None);
        assert_eq!(validate_settings(srv(None)).unwrap().server.unwrap().token, None);
    }

    #[test]
    fn a_server_token_round_trips_and_is_not_written_when_none() {
        let v = serde_json::to_value(srv(Some("tok"))).unwrap();
        assert_eq!(v["server"]["token"], "tok");
        let back: CenterSettings = serde_json::from_value(v).unwrap();
        assert_eq!(back.server.unwrap().token.as_deref(), Some("tok"));
        assert!(serde_json::to_value(srv(None)).unwrap()["server"].get("token").is_none());
        let old: CenterSettings = serde_json::from_str(r#"{"server":{"host":"10.0.0.1"}}"#).unwrap();
        assert_eq!(old.server.unwrap().token, None);
    }

    #[test]
    fn tidy_server_trims_a_stored_token() {
        let mut s = srv(Some(" t "));
        assert!(tidy_server(&mut s));
        assert_eq!(s.server.unwrap().token.as_deref(), Some("t"));
        assert!(!tidy_server(&mut srv(Some("t"))));
        assert!(tidy_server(&mut srv(Some(" "))));
        assert!(!tidy_server(&mut CenterSettings::default()));
    }

    fn with_remote(url: &str, token: Option<&str>) -> CenterSettings {
        CenterSettings { remote: Some(CenterRemote { url: url.into(), token: token.map(str::to_string) }), ..Default::default() }
    }

    #[test]
    fn an_old_remote_with_an_ip_moves_to_server() {
        let mut s = with_remote("http://192.168.1.200:7910/mcp", Some("rt"));
        assert!(migrate_remote(&mut s));
        assert_eq!(s.remote, None);
        assert_eq!(s.server, Some(CenterServer { host: "192.168.1.200".into(), port: None, token: Some("rt".into()) }));
        let mut s = with_remote("http://10.0.0.2:8000/mcp", None);
        assert!(migrate_remote(&mut s));
        assert_eq!(s.server, Some(CenterServer { host: "10.0.0.2".into(), port: Some(8000), token: None }));
        let mut s = with_remote("http://[::1]:7910/mcp", None);
        assert!(migrate_remote(&mut s));
        assert_eq!(s.server.unwrap().host, "::1");
    }

    #[test]
    fn only_a_remote_that_connects_the_same_way_moves() {
        for url in ["https://192.168.1.2:7910/mcp", "http://192.168.1.2:7910/custom", "http://192.168.1.2:7910/mcp?x=1"] {
            let mut s = with_remote(url, Some("rt"));
            assert!(!migrate_remote(&mut s), "{url}");
            assert_eq!(s.remote.as_ref().map(|r| r.url.as_str()), Some(url));
            assert!(s.server.is_none(), "{url}");
        }
    }

    #[test]
    fn a_remote_without_a_port_moves_as_port_80_and_without_a_token_has_no_token_key() {
        let mut s = with_remote("http://10.0.0.3/mcp", None);
        assert!(migrate_remote(&mut s));
        assert_eq!(s.server, Some(CenterServer { host: "10.0.0.3".into(), port: Some(80), token: None }));
        let json = serde_json::to_value(s.server.unwrap()).unwrap();
        assert!(json.get("token").is_none(), "{json}");
        assert_eq!(json["port"], 80);
    }

    #[test]
    fn an_old_remote_with_a_host_name_stays_and_an_existing_server_is_not_overwritten() {
        let mut s = with_remote("http://mac200:7910/mcp", Some("rt"));
        assert!(!migrate_remote(&mut s));
        assert!(s.remote.is_some() && s.server.is_none());
        let mut s = CenterSettings { server: srv(None).server, ..with_remote("http://192.168.1.9:7910/mcp", Some("rt")) };
        assert!(!migrate_remote(&mut s));
        assert!(s.remote.is_some());
        assert_eq!(s.server.unwrap().host, "10.0.0.1");
        assert!(!migrate_remote(&mut CenterSettings::default()));
    }

    #[test]
    fn settings_saved_before_the_server_field_still_read() {
        let s: CenterSettings = serde_json::from_str(r#"{"enabled":true,"port":7910,"token":"abcdefghijkl","remote":{"url":"http://h:7910/mcp","token":"t"}}"#).unwrap();
        assert_eq!(s.server, None);
        assert!(s.enabled);
        assert_eq!(s.remote.unwrap().url, "http://h:7910/mcp");
        // and a setting without a server is written without the key
        assert!(serde_json::to_value(CenterSettings::default()).unwrap().get("server").is_none());
    }

    #[test]
    fn stopping_while_attached_ends_stopped() {
        let center = Center::default();
        {
            let mut g = center.inner.lock().unwrap();
            g.state = RunState::Attached;
            g.desired = Some(CenterSettings::default());
        }
        ATTACHED.store(true, std::sync::atomic::Ordering::SeqCst);
        tauri::async_runtime::block_on(center.stop());
        let g = center.inner.lock().unwrap();
        assert_eq!(g.state, RunState::Stopped);
        assert!(g.desired.is_none());
        assert!(!attached());
    }

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    #[test]
    fn backoff_doubles_and_caps() {
        let seq: Vec<u64> = (0..9).map(|n| backoff_delay(n).as_secs()).collect();
        assert_eq!(seq, [2, 4, 8, 16, 32, 60, 60, 60, 60]);
        assert_eq!(backoff_delay(usize::MAX).as_secs(), 60);
    }

    #[test]
    fn supervisor_retries_then_gives_up_after_five() {
        let t0 = Instant::now();
        let mut sup = Supervisor::default();
        let mut got = Vec::new();
        for i in 0..5 {
            let now = t0 + secs(i * 10);
            sup.on_started(now);
            got.push(sup.on_abnormal_exit(now + secs(1)));
        }
        assert_eq!(got, [2, 4, 8, 16, 32].map(|n| ExitDecision::Retry(secs(n))));
        // 6th within 10 minutes
        sup.on_started(t0 + secs(60));
        assert_eq!(sup.on_abnormal_exit(t0 + secs(61)), ExitDecision::GiveUp);
    }

    #[test]
    fn old_failures_fall_out_of_the_window() {
        let t0 = Instant::now();
        let mut sup = Supervisor::default();
        for i in 0..5 {
            sup.on_abnormal_exit(t0 + secs(i));
        }
        // 11 minutes later the old five no longer count (and the run was not "healthy" either)
        assert_eq!(sup.on_abnormal_exit(t0 + secs(660)), ExitDecision::Retry(secs(2)));
        assert_eq!(sup.failure_count(), 1);
    }

    #[test]
    fn healthy_run_resets_failure_count() {
        let t0 = Instant::now();
        let mut sup = Supervisor::default();
        for i in 0..4 {
            sup.on_started(t0 + secs(i));
            sup.on_abnormal_exit(t0 + secs(i) + secs(1));
        }
        assert_eq!(sup.failure_count(), 4);
        // runs 5 minutes, then dies: history cleared, backoff starts over
        sup.on_started(t0 + secs(10));
        assert_eq!(sup.on_abnormal_exit(t0 + secs(10) + HEALTHY_AFTER), ExitDecision::Retry(secs(2)));
        assert_eq!(sup.failure_count(), 1);
        // just under 5 minutes does not reset
        sup.on_started(t0 + secs(320));
        assert_eq!(sup.on_abnormal_exit(t0 + secs(320) + HEALTHY_AFTER - secs(1)), ExitDecision::Retry(secs(4)));
    }

    #[test]
    fn running_event_name_matches_the_frontend() {
        // src/api/sessions.ts CENTER_RUNNING_EVENT
        assert_eq!(CENTER_RUNNING_EVENT, "bantou://center-running");
    }

    #[test]
    fn describe_exit_formats_code_and_signal() {
        assert_eq!(describe_exit(Some(1), None), "exit code 1");
        assert_eq!(describe_exit(None, Some(9)), "signal 9");
        assert_eq!(describe_exit(Some(1), Some(15)), "exit code 1, signal 15");
        assert_eq!(describe_exit(None, None), "unknown exit");
    }

    fn running_inner(generation: u64) -> Inner {
        let mut i = Inner::new();
        i.generation = generation;
        i.state = RunState::Running;
        i.pid = Some(1);
        i
    }

    #[test]
    fn terminated_of_old_generation_is_ignored() {
        let mut i = running_inner(2);
        assert_eq!(i.on_terminated(1, Some(1), None, Instant::now()), TermOutcome::Ignored);
        assert_eq!(i.state, RunState::Running);
        assert_eq!(i.pid, Some(1));
        assert_eq!(i.sup.failure_count(), 0);
    }

    #[test]
    fn the_launcher_key_stops_when_the_current_sidecar_exits() {
        let _g = crate::center_mcp::LAUNCHER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let url = crate::center_mcp::sidecar_url(7990);
        crate::center_mcp::set_launcher_url(Some(url.clone()));
        let mut i = running_inner(2);
        // an old generation ending does not touch the running sidecar's URL
        i.on_terminated(1, Some(1), None, Instant::now());
        assert!(crate::center_mcp::launcher_url_is(&url));
        // the running one ending (crash) clears it
        i.on_terminated(2, Some(1), None, Instant::now());
        assert!(!crate::center_mcp::launcher_url_is(&url));
    }

    #[test]
    fn intentional_stop_is_not_a_failure() {
        let mut i = running_inner(1);
        i.stopping = true;
        // even a non-zero code / signal after our own SIGTERM/SIGKILL
        assert_eq!(i.on_terminated(1, None, Some(9), Instant::now()), TermOutcome::Stopped);
        assert_eq!(i.state, RunState::Stopped);
        assert_eq!(i.sup.failure_count(), 0);
        assert_eq!(i.last_exit, None);
        assert_eq!(i.error, None);
    }

    #[test]
    fn unexpected_exit_schedules_restart_with_current_epoch() {
        let mut i = running_inner(1);
        i.epoch = 7;
        let out = i.on_terminated(1, None, Some(9), Instant::now());
        assert_eq!(out, TermOutcome::Retry { epoch: 7, delay: secs(2) });
        assert_eq!(i.state, RunState::Restarting);
        assert_eq!(i.last_exit.as_deref(), Some("signal 9"));
        assert!(i.child.is_none() && i.pid.is_none());
    }

    #[test]
    fn exit_code_zero_without_stop_is_still_abnormal() {
        let mut i = running_inner(1);
        assert!(matches!(i.on_terminated(1, Some(0), None, Instant::now()), TermOutcome::Retry { .. }));
        assert_eq!(i.last_exit.as_deref(), Some("exit code 0"));
    }

    #[test]
    fn giving_up_sets_error_with_reason_and_last_logs() {
        let t0 = Instant::now();
        let mut i = Inner::new();
        for n in 0..8 {
            push_log(&mut i, format!("line{n}"));
        }
        let mut last = TermOutcome::Ignored;
        for k in 0..6u64 {
            i.generation = k + 1;
            i.state = RunState::Running;
            last = i.on_terminated(k + 1, Some(2), None, t0 + secs(k));
        }
        assert_eq!(last, TermOutcome::GaveUp);
        assert_eq!(i.state, RunState::Error);
        let e = i.error.unwrap();
        assert!(e.contains("exit code 2") && e.contains("6 回"));
        assert!(e.contains("line7") && e.contains("line3") && !e.contains("line2"));
    }

    #[test]
    fn stop_bumps_epoch_so_scheduled_restart_is_stale() {
        // restart_after fires only when epoch matches; stop_locked bumps it.
        let mut i = running_inner(1);
        let TermOutcome::Retry { epoch, .. } = i.on_terminated(1, Some(1), None, Instant::now()) else {
            panic!("expected retry")
        };
        i.epoch += 1; // what stop_locked does
        assert_ne!(i.epoch, epoch);
    }
}
