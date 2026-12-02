//! The center process: spawned as a child of this app (#15 = X) and waited for.
//!
//! The center is started the "server" way (docs/design/center-graphql-server.md #24): no `--port`, so it
//! listens on the `port` of its config (default 7910) and nowhere else, on every address (`--bind 0.0.0.0`,
//! 2.4). The config is `center-server.json` in the state dir `~/.local/share/bantou/` (#9). It is a file of its
//! own: `center.json` is the one the desktop rewrites at every start of its own center ((a)).
//!
//! Moving from (a) to (b): the first time the config is created, the settings the desktop's center ran with
//! (`center.json`: workspace, claude path, public host, port, token) are carried over (`initial_config`), so the
//! sessions of the shared state dir keep their workspace and the clients that hold the token keep connecting.
//! An existing `center-server.json` is never rewritten.
//!
//! Restarting is launchd's job (#16): when the center ends, the app looks at whether another center uses the
//! configured port now: yes = exit 0 (yield), no = exit 1. launchd's KeepAlive (`SuccessfulExit: false`)
//! restarts the app only after a non-zero end. The center's own end status is not used. The desktop's backoff is not copied.
//!
//! The one restart this app does itself is the settings screen's "save and restart" (`restart`): the center is
//! stopped and started again inside the same instance, so that it reads the config again. The app does not end.

use crate::log;
use std::fs::{self, OpenOptions};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use tauri::AppHandle;

/// The bundled center binary (`externalBin`, placed next to this app's executable).
const SIDECAR: &str = "bantou-center";
pub const CONFIG_NAME: &str = "center-server.json";
/// The config the desktop writes for its own center ((a)), in the same state dir.
const DESKTOP_CONFIG_NAME: &str = "center.json";
/// What the first `center-server.json` takes over from the desktop's `center.json`: the settings of the sessions' work
/// (`workspace`, `remoteControl` = the claude path), the address handed to remote servers (`publicHost`), the port the
/// desktop's center listened on (so the desktop finds this center on the port it would start its own on; not written
/// when it is the default, which needs no key), and the
/// token (workers of running remote-caps and clients set up before hold it; without it the center makes a new internal one).
const CARRIED_KEYS: [&str; 5] = ["workspace", "remoteControl", "publicHost", "port", "token"];

/// The text of the first config: `{}` (every default), or the carried-over items when the desktop's config is there and readable.
pub fn initial_config(desktop_config: Option<&str>) -> String {
    let mut out = serde_json::Map::new();
    if let Some(serde_json::Value::Object(from)) = desktop_config.and_then(|t| serde_json::from_str(t).ok()) {
        for k in CARRIED_KEYS {
            // The default port is what the center listens on without the key: the config says a port only when it is another one.
            if let Some(v) = from.get(k).filter(|v| !v.is_null()).filter(|v| !(k == "port" && v.as_u64() == Some(u64::from(DEFAULT_PORT)))) {
                out.insert(k.to_string(), v.clone());
            }
        }
    }
    if out.is_empty() {
        return "{}\n".to_string();
    }
    let mut text = serde_json::to_string_pretty(&serde_json::Value::Object(out)).unwrap_or_else(|_| "{}".to_string());
    text.push('\n');
    text
}

/// Whether writing the first config failed only because the file is there now (never an error: it is not rewritten).
fn created_by_another(e: &std::io::Error) -> bool {
    e.kind() == std::io::ErrorKind::AlreadyExists
}

/// Write the first config, readable by the owner only (it can hold the token).
fn write_new_config(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    // `create_new`: never over an existing file.
    let mut f = OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(text.as_bytes())
}
/// SIGTERM to SIGKILL. The center's own shutdown waits up to 5 s for its children and hard-exits after another 5 s
/// (`packages/desktop/src-tauri/src/center.rs` `STOP_GRACE` has the same reasoning), so this must outlast that.
const STOP_GRACE: Duration = Duration::from_secs(15);

/// Pid of the running center (0: none).
static PID: AtomicU32 = AtomicU32::new(0);
/// `true` once the center has been waited for (set back to `false` when the next one is spawned).
static DONE: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
/// After SIGKILL: how long the end of the center is waited for.
const KILL_WAIT: Duration = Duration::from_secs(5);

/// What this app is doing with the center: the meaning of "the center ended" depends on it.
///
/// `RUN`: the center is meant to run. Its end is its own (the app ends: 0 or 1 by the port, see the module doc).
/// `RESTART`: the app is stopping it to start it again (`restart`). Its end is expected: the app stays.
/// `STOP`: the app is ending (`stop`). Final: nothing leaves this state, and no center is started any more.
pub struct Intent(AtomicU8);

const RUN: u8 = 0;
const RESTART: u8 = 1;
const STOP: u8 = 2;

impl Intent {
    pub const fn new() -> Self {
        Intent(AtomicU8::new(RUN))
    }
    /// The app is ending. From any state.
    pub fn begin_stop(&self) {
        self.0.store(STOP, Ordering::SeqCst);
    }
    /// `RUN` to `RESTART`. False (nothing changed) while stopping or while another restart is under way.
    pub fn begin_restart(&self) -> bool {
        self.0.compare_exchange(RUN, RESTART, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
    /// `RESTART` back to `RUN` (the old center is gone, the next one may be spawned). False when a stop came meanwhile:
    /// the state stays `STOP` and nothing is to be spawned.
    pub fn end_restart(&self) -> bool {
        self.0.compare_exchange(RESTART, RUN, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
    /// Whether a center that ends now ended on its own (not stopped by this app).
    pub fn ended_on_its_own(&self) -> bool {
        self.0.load(Ordering::SeqCst) == RUN
    }
}

static INTENT: Intent = Intent::new();
/// Held while the center is being stopped or started again: `stop` and `restart` do not run into each other.
static LIFECYCLE: Mutex<()> = Mutex::new(());

/// The arguments of the center. No `--port`: the port is the config's.
pub fn center_args(config: &str) -> Vec<String> {
    ["--transport", "http", "--bind", "0.0.0.0", "--config", config].iter().map(|s| s.to_string()).collect()
}

/// The marks Claude Code puts on the env of its child processes to say "this runs inside my session". When this app
/// is opened from (or inherits the env of) a Claude Code session, they are in the app's env; passed on to the center
/// they reach the session claudes the center starts, which then take themselves for children of that other session
/// and, for one, stop saving their transcripts ("Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker").
/// The center drops them too (packages/center/src/claude-parent-env.ts, the same list with the reason of each); the
/// app drops them already so the center itself does not run with them. Variables the app or a user sets on purpose
/// (CLAUDE_CONFIG_DIR, BANTOU_*, ...) are not in the list.
pub const CLAUDE_PARENT_SESSION_ENV: [&str; 14] = [
    "CLAUDE_CODE_CHILD_SESSION",                   // the child mark: an interactive session with it saves no transcript
    "CLAUDECODE",                                  // "runs inside Claude Code": the claude takes itself for a nested start
    "CLAUDE_CODE_SESSION_ID",                      // the parent session's id: recorded as derived from that session
    "CLAUDE_CODE_SESSION_ATTENDED",                // whether a person attends the parent session
    "CLAUDE_PID",                                  // the parent claude's pid
    "CLAUDE_CODE_CHILD_NOTES_DIR",                 // the parent session's dir for its children's notes
    "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",         // the ids of the sessions that started it: recorded as derived
    "CLAUDE_CODE_STARTER_MAY_HOLD_CONNECTOR_FILE", // a state of the parent session
    "CLAUDE_CODE_MESSAGING_SOCKET",                // the parent session's messaging socket
    "CLAUDE_CODE_MESSAGING_TOKEN",                 // the parent session's messaging key
    "CLAUDE_CODE_ENTRYPOINT",                      // how the parent was started (sdk-cli, ...): not how the session is
    "CLAUDE_CODE_EXECPATH",                        // the parent claude's executable
    "CLAUDE_EFFORT",                               // the parent session's effort
    "AI_AGENT",                                    // put by Claude Code on the children of its agents
];

/// Drops `CLAUDE_PARENT_SESSION_ENV` from the env the command starts with (the rest of this app's env is kept).
pub fn drop_claude_parent_markers(cmd: &mut Command) -> &mut Command {
    for name in CLAUDE_PARENT_SESSION_ENV {
        cmd.env_remove(name);
    }
    cmd
}

/// The port of the center when its config has none.
const DEFAULT_PORT: u16 = 7910;

/// The `port` of the config text (default 7910 when absent, not a valid port, or the text is not JSON).
pub fn port_of(config_text: &str) -> u16 {
    serde_json::from_str::<serde_json::Value>(config_text)
        .ok()
        .and_then(|v| v.get("port").and_then(|p| p.as_u64()))
        .and_then(|p| u16::try_from(p).ok())
        .unwrap_or(DEFAULT_PORT)
}

/// The port the center listens on: the config's, or (no config yet) the one the first config will carry.
pub fn configured_port() -> u16 {
    let dir = log::state_dir();
    let text = fs::read_to_string(dir.join(CONFIG_NAME))
        .unwrap_or_else(|_| initial_config(fs::read_to_string(dir.join(DESKTOP_CONFIG_NAME)).ok().as_deref()));
    port_of(&text)
}

/// Whether something accepts connections on the configured port now (another center).
pub fn port_in_use(port: u16) -> bool {
    use std::net::{Ipv4Addr, SocketAddr, TcpStream};
    port != 0 && TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(1)).is_ok()
}

/// The end status of the app after the center ended on its own: 0 when another center uses the
/// configured port now (yield, no restart), 1 otherwise (launchd restarts). The center's own end status is not used.
pub fn exit_code_after_center(port_in_use: bool) -> i32 {
    if port_in_use {
        0
    } else {
        1
    }
}

/// The config handed to the center (`--config`).
pub fn config_path() -> std::path::PathBuf {
    log::state_dir().join(CONFIG_NAME)
}

/// Spawns the center and waits for it in a thread. A failure to start ends the app with 1.
pub fn start(app: AppHandle) {
    let dir = log::state_dir();
    let config = config_path();
    if let Err(e) = fs::create_dir_all(&dir) {
        log::line(&format!("state dir を作れない: {} ({e})", dir.display()));
        app.exit(1);
        return;
    }
    // A config of its own, created once: the settings of the desktop's center when there are some (moving from (a)),
    // else empty (every setting has its default: port 7910, no key ranges).
    if !config.exists() {
        let desktop = fs::read_to_string(dir.join(DESKTOP_CONFIG_NAME)).ok();
        let text = initial_config(desktop.as_deref());
        match write_new_config(&config, &text) {
            Ok(()) => log::line(&format!(
                "config を作った: {}{}",
                config.display(),
                if text.trim() == "{}" { "" } else { "（desktop の center.json から workspace・claude の path・publicHost・port・token を引き継いだ）" }
            )),
            // Another instance (Finder's and launchd's start together) made it between the look and the write: use that one.
            Err(e) if created_by_another(&e) => log::line(&format!("config は既に在る: {}", config.display())),
            Err(e) => {
                log::line(&format!("config を作れない: {} ({e})", config.display()));
                app.exit(1);
                return;
            }
        }
    }
    if let Err(why) = spawn(&app) {
        log::line(&why);
        app.exit(1);
        return;
    }

    // launchd stops the app with SIGTERM: stop the center first (RunEvent::Exit calls `stop`), then end.
    std::thread::spawn(move || {
        use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
        let Ok(mut signals) = signal_hook::iterator::Signals::new([SIGTERM, SIGINT, SIGHUP]) else {
            log::line("signal を受けられない");
            return;
        };
        if let Some(sig) = signals.forever().next() {
            log::line(&format!("signal {sig}: 終了する"));
            app.exit(0);
        }
    });
}

/// Spawns the center and a thread that waits for it. The error is the line for the log.
fn spawn(app: &AppHandle) -> Result<(), String> {
    let config = config_path();
    let sidecar = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join(SIDECAR)))
        .ok_or_else(|| "center の binary の場所を決められない".to_string())?;
    // The center's own output goes to the app's log too.
    let out = OpenOptions::new().create(true).append(true).open(log::log_path());
    let (stdout, stderr) = match out.and_then(|f| f.try_clone().map(|g| (f, g))) {
        Ok((a, b)) => (Stdio::from(a), Stdio::from(b)),
        Err(_) => (Stdio::null(), Stdio::null()),
    };
    let mut cmd = Command::new(&sidecar);
    let mut child = drop_claude_parent_markers(&mut cmd)
        .args(center_args(&config.to_string_lossy()))
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .spawn()
        .map_err(|e| format!("center を起動できない: {} ({e})", sidecar.display()))?;
    *DONE.0.lock().unwrap() = false;
    PID.store(child.id(), Ordering::SeqCst);
    log::line(&format!("center を起動した: pid={} {}", child.id(), sidecar.display()));

    let waiter = app.clone();
    std::thread::spawn(move || {
        let status = child.wait();
        // Read before `DONE` is set: a restart goes back to `RUN` (and spawns the next center) only after it saw `DONE`,
        // so the end of the center it stopped is never taken for the center's own end.
        let own = INTENT.ended_on_its_own();
        PID.store(0, Ordering::SeqCst);
        *DONE.0.lock().unwrap() = true;
        DONE.1.notify_all();
        if !own {
            return;
        }
        match status {
            Ok(s) => log::line(&format!("center が終わった: {s}")),
            Err(e) => log::line(&format!("center を待てない: {e}")),
        }
        let port = port_of(&fs::read_to_string(&config).unwrap_or_default());
        let in_use = port_in_use(port);
        log::line(&format!("port {port} は{}", if in_use { "別の center が使用中: 譲って終わる" } else { "空き: 終わって launchd の再起動を待つ" }));
        waiter.exit(exit_code_after_center(in_use));
    });
    Ok(())
}

/// SIGTERM, then SIGKILL after `STOP_GRACE`. Returns whether the center is gone (true as well when none runs).
fn terminate() -> bool {
    let pid = PID.load(Ordering::SeqCst);
    if pid == 0 {
        return true;
    }
    log::line(&format!("center を止める: pid={pid}"));
    // SAFETY: plain kill(2) on the pid of our own child.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    let guard = DONE.0.lock().unwrap();
    let (guard, res) = DONE.1.wait_timeout_while(guard, STOP_GRACE, |done| !*done).unwrap();
    if !res.timed_out() {
        return true;
    }
    log::line("center が間に合わず SIGKILL");
    // SAFETY: as above.
    unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
    let (_guard, res) = DONE.1.wait_timeout_while(guard, KILL_WAIT, |done| !*done).unwrap();
    !res.timed_out()
}

/// Stops the center and returns when it is gone. The app is ending: no center is started after this.
pub fn stop() {
    INTENT.begin_stop();
    // A restart under way finishes its stopping first (it then sees the stop and starts nothing).
    let _lifecycle = LIFECYCLE.lock().unwrap_or_else(|e| e.into_inner());
    terminate();
}

/// Stops the center and starts it again in this instance (the settings screen: the center reads its config at start only).
/// The app keeps running. Every session of the center stops and comes back (`--continue`), as with any start of the center.
/// The error is the text for the screen. When the center cannot be started again, the app ends with 1, as at the first start.
pub fn restart(app: &AppHandle) -> Result<(), String> {
    let _lifecycle = LIFECYCLE.lock().unwrap_or_else(|e| e.into_inner());
    if !INTENT.begin_restart() {
        return Err("app が終わる途中なので、起動し直さない".to_string());
    }
    log::line("center を起動し直す");
    let gone = terminate();
    if !INTENT.end_restart() {
        return Err("app が終わる途中なので、起動し直さない".to_string());
    }
    if !gone {
        // Still there: it stays this app's center, and its end is its own again.
        log::line("center が止まらない。起動し直さない");
        return Err("center が止まらないので、起動し直せない".to_string());
    }
    spawn(app).map_err(|why| {
        log::line(&why);
        app.exit(1);
        why
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn center_args_have_no_port() {
        let a = center_args("/c.json");
        assert!(!a.iter().any(|x| x == "--port"));
        assert_eq!(a, ["--transport", "http", "--bind", "0.0.0.0", "--config", "/c.json"]);
    }

    #[test]
    fn the_center_starts_without_the_claude_parent_session_marks() {
        let mut cmd = Command::new("true");
        cmd.env("BANTOU_KEEP", "1");
        drop_claude_parent_markers(&mut cmd);
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned())))
            .collect();
        for name in CLAUDE_PARENT_SESSION_ENV {
            assert!(envs.contains(&(name.to_string(), None)), "{name} is not removed");
        }
        for name in ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT"] {
            assert!(CLAUDE_PARENT_SESSION_ENV.contains(&name), "{name}");
        }
        // only the marks: what is set on purpose stays, and the rest of the env is inherited (not cleared)
        assert!(envs.contains(&("BANTOU_KEEP".to_string(), Some("1".to_string()))));
        assert!(!CLAUDE_PARENT_SESSION_ENV.contains(&"CLAUDE_CONFIG_DIR"));
        assert_eq!(envs.len(), CLAUDE_PARENT_SESSION_ENV.len() + 1);
    }

    #[test]
    fn exit_code_follows_the_port_not_the_centers_end() {
        // Another center holds the port: yield (0, no restart). Free: 1 (launchd restarts).
        assert_eq!(exit_code_after_center(true), 0);
        assert_eq!(exit_code_after_center(false), 1);
    }

    #[test]
    fn the_first_config_takes_over_the_desktops_settings() {
        // nothing to take over
        assert_eq!(initial_config(None), "{}\n");
        assert_eq!(initial_config(Some("not json")), "{}\n");
        assert_eq!(initial_config(Some("{}")), "{}\n");
        // what the desktop writes (`packages/desktop/src-tauri/src/center.rs::build_config`), plus keys this app does not carry
        let desktop = r#"{"workspace":"/Users/u/.bantou","remoteControl":{"claude":"/opt/claude"},"token":"abcdefghijklmnop","publicHost":"192.168.1.200","port":7920,"projects":[],"logDir":"/x"}"#;
        let v: serde_json::Value = serde_json::from_str(&initial_config(Some(desktop))).unwrap();
        assert_eq!(v["workspace"], "/Users/u/.bantou");
        assert_eq!(v["remoteControl"]["claude"], "/opt/claude");
        assert_eq!(v["publicHost"], "192.168.1.200");
        assert_eq!(v["token"], "abcdefghijklmnop");
        assert_eq!(v["port"], 7920);
        assert!(v.get("projects").is_none());
        assert!(v.get("logDir").is_none());
        // the port it will listen on is the carried one
        assert_eq!(port_of(&initial_config(Some(desktop))), 7920);
        // a config of an earlier desktop has no port: the default applies
        assert_eq!(port_of(&initial_config(Some(r#"{"workspace":"/w"}"#))), 7910);
        // the default port is not written (no key = 7910): the port is in the config only when it is another one
        let v: serde_json::Value = serde_json::from_str(&initial_config(Some(r#"{"workspace":"/w","port":7910}"#))).unwrap();
        assert_eq!(v, serde_json::json!({"workspace": "/w"}));
        assert_eq!(initial_config(Some(r#"{"port":7910}"#)), "{}\n");
        assert_eq!(port_of(&initial_config(Some(r#"{"port":7910}"#))), 7910);
    }

    #[test]
    fn a_restart_does_not_look_like_the_centers_own_end() {
        let i = Intent::new();
        // running: the end of the center is its own (the app ends)
        assert!(i.ended_on_its_own());
        // restart: the end of the stopped center is expected, and a second restart does not start meanwhile
        assert!(i.begin_restart());
        assert!(!i.ended_on_its_own());
        assert!(!i.begin_restart());
        // the old center is gone: back to running, so the end of the next center is its own again (unlike `stop`, which stays)
        assert!(i.end_restart());
        assert!(i.ended_on_its_own());
        assert!(!i.end_restart());
        // and it can be restarted again
        assert!(i.begin_restart());
        assert!(i.end_restart());
    }

    #[test]
    fn a_stop_is_final_and_wins_over_a_restart() {
        // stop while running: no restart after it
        let i = Intent::new();
        i.begin_stop();
        assert!(!i.ended_on_its_own());
        assert!(!i.begin_restart());
        assert!(!i.ended_on_its_own());
        // stop in the middle of a restart: the restart does not go back to running (nothing is spawned)
        let i = Intent::new();
        assert!(i.begin_restart());
        i.begin_stop();
        assert!(!i.end_restart());
        assert!(!i.ended_on_its_own());
        assert!(!i.begin_restart());
    }

    #[test]
    fn the_first_config_is_private_and_never_overwrites() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("test-config-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("center-server.json");
        let _ = fs::remove_file(&path);
        write_new_config(&path, "{\"port\":1}\n").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let again = write_new_config(&path, "{}\n").unwrap_err();
        // the file another instance made first is not an error to stop for
        assert!(created_by_another(&again));
        assert!(!created_by_another(&std::io::Error::from(std::io::ErrorKind::PermissionDenied)));
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"port\":1}\n");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn port_comes_from_the_config() {
        assert_eq!(port_of("{}"), 7910);
        assert_eq!(port_of(""), 7910);
        assert_eq!(port_of(r#"{"port": 8123}"#), 8123);
        assert_eq!(port_of(r#"{"port": 70000}"#), 7910);
        assert_eq!(port_of("not json"), 7910);
    }
}
