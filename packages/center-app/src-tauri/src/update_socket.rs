//! The socket the center (this app's child) asks for the update through (docs/design/center-update-button.md 3.4):
//! `~/.local/share/bantou/center-update/control.sock`, for the owner only.
//!
//! One connection, one request: a line of JSON in, a line of JSON out.
//! `{"op":"status"}`, `{"op":"check"}` → `{"ok":true,"status":{…}}`; `{"op":"start","version":"X.Y.Z","workingSessions":[…]}`
//! → `{"ok":true}`; a refusal is `{"ok":false,"code":"…","message":"…"}`.
//! Nothing here asks the center anything: it may be waiting for this very answer.

use crate::update::{Refusal, Updater};
use crate::{log, update_run};
use serde_json::{json, Value};
use std::fs::{self, Permissions};
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const SOCKET_NAME: &str = "control.sock";

/// What one connection may take, so that none keeps the others out.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The length of the request.
    pub bytes: usize,
    /// The time for the whole request to arrive, and for the answer to be taken.
    pub time: Duration,
    /// Connections at the same time.
    pub connections: usize,
}

const LIMITS: Limits = Limits { bytes: 64 * 1024, time: Duration::from_secs(5), connections: 32 };

#[derive(Debug, PartialEq, Eq)]
enum Request {
    Status,
    Check,
    Start { version: String, working: Vec<String> },
}

fn parse(line: &[u8]) -> Result<Request, String> {
    let v: Value = serde_json::from_slice(line).map_err(|_| "要求が JSON でない".to_string())?;
    match v.get("op").and_then(Value::as_str) {
        Some("status") => Ok(Request::Status),
        Some("check") => Ok(Request::Check),
        Some("start") => {
            let version = v.get("version").and_then(Value::as_str).ok_or("version が無い")?.to_string();
            let working = v
                .get("workingSessions")
                .and_then(Value::as_array)
                .and_then(|a| a.iter().map(|n| n.as_str().map(String::from)).collect::<Option<Vec<_>>>())
                .ok_or("workingSessions が名前の一覧でない")?;
            Ok(Request::Start { version, working })
        }
        _ => Err("知らない op".to_string()),
    }
}

fn refused(code: &str, message: &str) -> Value {
    json!({ "ok": false, "code": code, "message": message })
}

fn answer(updater: &Arc<Updater>, line: &[u8]) -> Value {
    let status = || json!({ "ok": true, "status": updater.status() });
    match parse(line) {
        Err(why) => refused("bad_request", &why),
        Ok(Request::Status) => status(),
        Ok(Request::Check) => match updater.check() {
            Ok(()) => status(),
            // The status has no place for the reason.
            Err(why) => refused("failed", &why),
        },
        Ok(Request::Start { version, working }) => match updater.start(&version, &working) {
            Ok(()) => json!({ "ok": true }),
            Err(Refusal { code, message }) => refused(code, &message),
        },
    }
}

/// Reads up to the end of the line (or of the input). `None`: the other side sent nothing and went away.
fn read_request(stream: &mut UnixStream, limits: Limits) -> Result<Option<Vec<u8>>, String> {
    let end = Instant::now() + limits.time;
    let mut line = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        // The time of the whole request, not of one read: a byte now and then does not extend it.
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err("要求が時間の内に来ない".to_string());
        }
        // Fails on macOS when the other side has closed already: the read then returns at once.
        let _ = stream.set_read_timeout(Some(left));
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(Some(line).filter(|l| !l.is_empty())),
            Ok(n) => {
                let newline = chunk[..n].iter().position(|b| *b == b'\n');
                line.extend_from_slice(&chunk[..newline.unwrap_or(n)]);
                if line.len() > limits.bytes {
                    return Err("要求が大きすぎる".to_string());
                }
                if newline.is_some() {
                    return Ok(Some(line));
                }
            }
            Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => {}
            Err(e) => return Err(format!("要求を読めない: {e}")),
        }
    }
}

fn send(stream: &mut UnixStream, limits: Limits, value: &Value) {
    let _ = stream.set_write_timeout(Some(limits.time));
    // The other side may be gone: nobody to tell.
    let _ = stream.write_all(format!("{value}\n").as_bytes());
}

/// Makes the socket. `None`: another instance of the app listens there (its center has the port), and it stays its.
/// The file of an instance that is gone is removed.
fn bind(dir: &Path) -> io::Result<Option<UnixListener>> {
    update_run::ensure_dir(dir)?;
    let path = dir.join(SOCKET_NAME);
    if UnixStream::connect(&path).is_ok() {
        return Ok(None);
    }
    match fs::remove_file(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let listener = UnixListener::bind(&path)?;
    // Until here the directory (0700) keeps the others out.
    fs::set_permissions(&path, Permissions::from_mode(0o600))?;
    Ok(Some(listener))
}

fn serve(listener: UnixListener, limits: Limits, updater: Arc<Updater>) {
    let open = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else {
            // Out of file descriptors, for one: not in a busy loop.
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        if open.fetch_add(1, Ordering::SeqCst) >= limits.connections {
            open.fetch_sub(1, Ordering::SeqCst);
            send(&mut stream, limits, &refused("failed", "同時の接続が多すぎる"));
            continue;
        }
        let (updater, mine) = (updater.clone(), Open(open.clone()));
        // Not started (no more threads): the closure is dropped, and with it the connection and its place.
        let _ = std::thread::Builder::new().spawn(move || {
            let _mine = mine;
            let reply = match read_request(&mut stream, limits) {
                Ok(None) => return,
                Ok(Some(line)) => answer(&updater, &line),
                Err(why) => refused("bad_request", &why),
            };
            send(&mut stream, limits, &reply);
        });
    }
}

/// The place of one connection, given back when it ends.
struct Open(Arc<AtomicUsize>);

impl Drop for Open {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Opens the socket for as long as the app runs. Without it the center says that it cannot be updated; nothing else changes.
pub fn open(dir: PathBuf, updater: Arc<Updater>) {
    std::thread::spawn(move || loop {
        match bind(&dir) {
            Ok(Some(listener)) => return serve(listener, LIMITS, updater),
            Ok(None) => std::thread::sleep(Duration::from_secs(5)),
            Err(e) => return log::line(&format!("更新の依頼の受け口（{SOCKET_NAME}）を作れない: {e}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update_release::tests::{release, SHA};
    use crate::update_release::Version;
    use crate::update_run::tests::{mode, wait_for, TestDir};
    use crate::update_run::{Phase, DIR_NAME, SCRIPT_NAME, STATUS_NAME};
    use std::sync::Mutex;

    const QUICK: Limits = Limits { bytes: 1000, time: Duration::from_millis(300), connections: 4 };

    /// An updater that reports as the real one does, and ends when the test writes `go`.
    const FAKE_SCRIPT: &str = r#"#!/bin/bash
cd "$(dirname "$0")" || exit 9
printf '%s\n' "$@" > args
report() {
  echo "{\"schema\":1,\"state\":\"$1\",\"from\":\"0.1.80\",\"to\":\"$2\",\"updatedAt\":\"2026-12-08T03:04:05Z\",\"pid\":$$,\"message\":\"\",\"workingSessions\":[]}" > status.tmp
  mv status.tmp status.json
}
report downloading "$2"
for _ in $(seq 400); do [ -e go ] && break; sleep 0.05; done
report succeeded "$2"
"#;

    struct Fixture {
        t: TestDir,
        updater: Arc<Updater>,
        /// What GitHub answers now.
        github: Arc<Mutex<Result<String, String>>>,
    }

    impl Fixture {
        fn new(script: &str) -> Fixture {
            let t = TestDir::new();
            fs::write(t.0.join(SCRIPT_NAME), script).unwrap();
            let github = Arc::new(Mutex::new(Ok(release("0.1.81").to_string())));
            let answer = github.clone();
            let updater = Arc::new(Updater::new(
                Version::parse("0.1.80").unwrap(),
                t.0.join(DIR_NAME),
                t.0.join(SCRIPT_NAME),
                Box::new(move || answer.lock().unwrap().clone()),
                Box::new(|| {}),
            ));
            let f = Fixture { t, updater, github };
            let listener = bind(&f.dir()).unwrap().unwrap();
            let updater = f.updater.clone();
            std::thread::spawn(move || serve(listener, QUICK, updater));
            f
        }

        fn dir(&self) -> PathBuf {
            self.t.0.join(DIR_NAME)
        }

        fn connect(&self) -> UnixStream {
            let s = UnixStream::connect(self.dir().join(SOCKET_NAME)).unwrap();
            // Fails on macOS when the other side has closed already (refused at once): the read then returns at once.
            let _ = s.set_read_timeout(Some(Duration::from_secs(20)));
            s
        }

        fn ask(&self, line: &str) -> Value {
            let mut s = self.connect();
            s.write_all(format!("{line}\n").as_bytes()).unwrap();
            reply(&mut s)
        }

        fn start(&self, version: &str) -> Value {
            self.ask(&json!({ "op": "start", "version": version, "workingSessions": ["a", "b"] }).to_string())
        }
    }

    /// The whole answer: one line, then the end.
    fn reply(s: &mut UnixStream) -> Value {
        let mut text = String::new();
        s.read_to_string(&mut text).unwrap();
        assert_eq!(text.matches('\n').count(), 1, "{text}");
        assert!(text.ends_with('\n'));
        serde_json::from_str(&text).unwrap()
    }

    fn assert_refused(v: &Value, code: &str) {
        assert_eq!(v["ok"], false, "{v}");
        assert_eq!(v["code"], code, "{v}");
        assert!(!v["message"].as_str().unwrap().is_empty());
    }

    #[test]
    fn the_socket_is_for_the_owner_only_and_replaces_a_dead_one() {
        let t = TestDir::new();
        let dir = t.0.join("state").join(DIR_NAME);
        let path = dir.join(SOCKET_NAME);
        let first = bind(&dir).unwrap().unwrap();
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&path), 0o600);
        // somebody listens: left alone
        assert!(bind(&dir).unwrap().is_none());
        // the file of an app that is gone
        drop(first);
        assert!(path.exists());
        let _second = bind(&dir).unwrap().unwrap();
        assert_eq!(mode(&path), 0o600);
        assert!(UnixStream::connect(&path).is_ok());
    }

    #[test]
    fn status_and_check_have_the_agreed_form() {
        let f = Fixture::new(FAKE_SCRIPT);
        let unchecked = json!({ "ok": true, "status": { "appVersion": "0.1.80", "latestVersion": null, "checkedAt": null, "checking": false, "run": null } });
        assert_eq!(f.ask(r#"{"op":"status"}"#), unchecked);
        let v = f.ask(r#"{"op":"check"}"#);
        assert_eq!(v["ok"], true);
        assert_eq!(v["status"]["latestVersion"], "0.1.81");
        assert!(crate::clock::parse_iso8601(v["status"]["checkedAt"].as_str().unwrap()).is_some());
        assert_eq!(f.ask(r#"{"op":"status"}"#), v);
        // the report of the updater is handed on as it is
        let report = json!({ "schema": 1, "state": "failed", "from": "0.1.80", "to": "0.1.81", "startedAt": "s", "updatedAt": "u", "pid": 5, "message": "m", "workingSessions": ["a"] });
        fs::write(f.dir().join(STATUS_NAME), report.to_string()).unwrap();
        assert_eq!(f.ask(r#"{"op":"status"}"#)["status"]["run"], report);
        fs::write(f.dir().join(STATUS_NAME), "{").unwrap();
        assert_eq!(f.ask(r#"{"op":"status"}"#)["status"]["run"], Value::Null);
        // not reached: the reason, and what was found before does not count any more
        *f.github.lock().unwrap() = Err("GitHub に通信できない: x".into());
        let v = f.ask(r#"{"op":"check"}"#);
        assert_refused(&v, "failed");
        assert_eq!(v["message"], "GitHub に通信できない: x");
        assert_eq!(f.ask(r#"{"op":"status"}"#), unchecked);
    }

    #[test]
    fn a_status_is_answered_while_a_check_waits_for_github() {
        let t = TestDir::new();
        let (go, gate) = std::sync::mpsc::channel::<()>();
        let gate = Mutex::new(gate);
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        let updater = Arc::new(Updater::new(
            Version::parse("0.1.80").unwrap(),
            t.0.clone(),
            t.0.join(SCRIPT_NAME),
            Box::new(move || {
                count.fetch_add(1, Ordering::SeqCst);
                gate.lock().unwrap().recv().unwrap();
                Ok(release("0.1.81").to_string())
            }),
            Box::new(|| {}),
        ));
        let checks: Vec<_> = (0..2)
            .map(|_| {
                let u = updater.clone();
                std::thread::spawn(move || answer(&u, br#"{"op":"check"}"#))
            })
            .collect();
        wait_for("the check to begin", || updater.status()["checking"] == true);
        // both are in: the second waits for the first
        std::thread::sleep(Duration::from_millis(100));
        // enough for two questions, so that a second one is counted below and does not hang the test
        go.send(()).unwrap();
        go.send(()).unwrap();
        for c in checks {
            assert_eq!(c.join().unwrap()["status"]["latestVersion"], "0.1.81");
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert_eq!(updater.status()["checking"], false);
    }

    #[test]
    fn start_is_refused_unless_the_version_was_found_and_is_newer() {
        let f = Fixture::new(FAKE_SCRIPT);
        assert_refused(&f.start("0.1.81"), "not_checked");
        // the last check did not get through
        *f.github.lock().unwrap() = Err("x".into());
        f.ask(r#"{"op":"check"}"#);
        assert_refused(&f.start("0.1.81"), "not_checked");
        // a newer release that cannot be installed is not found
        let mut no_digest = release("0.1.81");
        no_digest["assets"][1]["digest"] = Value::Null;
        *f.github.lock().unwrap() = Ok(no_digest.to_string());
        let v = f.ask(r#"{"op":"check"}"#);
        assert_refused(&v, "failed");
        assert!(v["message"].as_str().unwrap().contains("digest"));
        assert_refused(&f.start("0.1.81"), "not_checked");
        // another version than the one that was found
        *f.github.lock().unwrap() = Ok(release("0.1.82").to_string());
        f.ask(r#"{"op":"check"}"#);
        assert_refused(&f.start("0.1.81"), "version_mismatch");
        // the same, and an older one (whose assets do not matter)
        for v in ["0.1.80", "0.1.79"] {
            let mut r = release(v);
            r["assets"] = json!([]);
            *f.github.lock().unwrap() = Ok(r.to_string());
            assert_eq!(f.ask(r#"{"op":"check"}"#)["status"]["latestVersion"], v);
            assert_refused(&f.start(v), "not_newer");
        }
        assert!(!f.dir().join(SCRIPT_NAME).exists(), "nothing was started");
    }

    #[test]
    fn one_update_runs_at_a_time() {
        let f = Fixture::new(FAKE_SCRIPT);
        // the result of an earlier update
        let earlier = r#"{"schema":1,"state":"succeeded","from":"0.1.79","to":"0.1.80","pid":1}"#;
        fs::write(f.dir().join(STATUS_NAME), earlier).unwrap();
        f.ask(r#"{"op":"check"}"#);
        assert_eq!(f.start("0.1.81"), json!({ "ok": true }));
        // right after the answer, the report is the one of this run
        let run = f.ask(r#"{"op":"status"}"#)["status"]["run"].clone();
        assert_eq!((run["state"].as_str(), run["to"].as_str()), (Some("downloading"), Some("0.1.81")));
        let url = "https://github.com/unagents/bantou/releases/download/v0.1.81/bantou_0.1.81_aarch64.dmg";
        let args = fs::read_to_string(f.dir().join("args")).unwrap();
        assert_eq!(args.lines().collect::<Vec<_>>(), ["--version", "0.1.81", "--url", url, "--sha256", SHA, "--working", "a,b"]);
        assert_eq!(mode(&f.dir().join(SCRIPT_NAME)), 0o700);
        assert_refused(&f.start("0.1.81"), "busy");
        fs::write(f.dir().join("go"), "").unwrap();
        wait_for("the end of the update", || !f.updater.snapshot().busy);
        assert_eq!(f.ask(r#"{"op":"status"}"#)["status"]["run"]["state"], "succeeded");
        // the next one can start
        assert_eq!(f.start("0.1.81"), json!({ "ok": true }));
        wait_for("the end of the second update", || !f.updater.snapshot().busy);
    }

    #[test]
    fn an_updater_of_the_app_before_keeps_the_next_one_out() {
        let f = Fixture::new(FAKE_SCRIPT);
        f.ask(r#"{"op":"check"}"#);
        let report = |pid: u32| format!(r#"{{"schema":1,"state":"verifying","to":"0.1.80","pid":{pid}}}"#);
        fs::write(f.dir().join(STATUS_NAME), report(std::process::id())).unwrap();
        assert_refused(&f.start("0.1.81"), "busy");
        // it died in the middle: the next one can start
        let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        gone.wait().unwrap();
        fs::write(f.dir().join(STATUS_NAME), report(gone.id())).unwrap();
        fs::write(f.dir().join("go"), "").unwrap();
        assert_eq!(f.start("0.1.81"), json!({ "ok": true }));
        wait_for("the end of the update", || !f.updater.snapshot().busy);
    }

    #[test]
    fn an_ended_update_is_followed_until_its_updater_is_gone() {
        let t = TestDir::new();
        let path = t.0.join(STATUS_NAME);
        let changes = Arc::new(AtomicUsize::new(0));
        let count = changes.clone();
        let changed = Box::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
        });
        let updater = Arc::new(Updater::new(Version::parse("0.1.81").unwrap(), t.0.clone(), t.0.join(SCRIPT_NAME), Box::new(|| Err("x".into())), changed));
        // the updater that brought this app: it called it a success, and is still there
        let mut helper = std::process::Command::new("/bin/sleep").arg("60").spawn().unwrap();
        fs::write(&path, format!(r#"{{"schema":1,"state":"succeeded","to":"0.1.81","pid":{}}}"#, helper.id())).unwrap();
        updater.follow();
        wait_for("a second look", || changes.load(Ordering::SeqCst) >= 2);
        assert!(!updater.snapshot().busy);
        helper.kill().unwrap();
        helper.wait().unwrap();
        // only the thread that follows holds the second reference
        wait_for("the end of the following", || Arc::strong_count(&updater) == 1);
    }

    #[test]
    fn an_updater_that_does_not_start_is_a_failure() {
        // ends without a report (2: it cannot use its directory); the result of an earlier update is not taken for its own
        let f = Fixture::new("");
        fs::write(f.dir().join(STATUS_NAME), r#"{"schema":1,"state":"succeeded","to":"0.1.80","pid":1}"#).unwrap();
        f.ask(r#"{"op":"check"}"#);
        for (end, words) in [("exit 1", "結果を書かずに終わった（exit status: 1）"), ("exit 2", "（state dir）を使えなかった（exit status: 2）"), ("kill -9 $$", "signal: 9")] {
            fs::write(f.t.0.join(SCRIPT_NAME), format!("#!/bin/bash\n{end}\n")).unwrap();
            let v = f.start("0.1.81");
            assert_refused(&v, "failed");
            assert!(v["message"].as_str().unwrap().contains(words), "{v}");
            let s = f.updater.snapshot();
            assert!(!s.busy && s.run.is_none() && s.helper_error.is_some(), "{end}");
        }
        // not in the app
        fs::remove_file(f.t.0.join(SCRIPT_NAME)).unwrap();
        let v = f.start("0.1.81");
        assert_refused(&v, "failed");
        assert!(v["message"].as_str().unwrap().contains("写せない"), "{v}");
        assert!(!f.updater.snapshot().busy);
    }

    #[test]
    fn an_updater_that_finds_another_one_at_work_is_busy() {
        let f = Fixture::new("#!/bin/bash\nexit 3\n");
        f.ask(r#"{"op":"check"}"#);
        // the other one has called it a success, but is still there (and holds the lock): only its exit code tells
        let other = json!({ "schema": 1, "state": "succeeded", "to": "0.1.80", "pid": std::process::id() });
        fs::write(f.dir().join(STATUS_NAME), other.to_string()).unwrap();
        let v = f.start("0.1.81");
        assert_refused(&v, "busy");
        assert!(v["message"].as_str().unwrap().contains("別の更新が動いている"), "{v}");
        assert!(!f.updater.snapshot().busy);
        // the report is the other one's, and stays in sight
        assert_eq!(f.ask(r#"{"op":"status"}"#)["status"]["run"], other);
    }

    #[test]
    fn a_run_nobody_touched_for_ten_minutes_does_not_keep_the_next_one_out() {
        let f = Fixture::new(FAKE_SCRIPT);
        f.ask(r#"{"op":"check"}"#);
        // the pid is alive both times: it can be another process by now
        let touched = |secs_ago: i64| {
            let at = crate::clock::iso8601(crate::clock::now() - secs_ago);
            fs::write(f.dir().join(STATUS_NAME), json!({ "schema": 1, "state": "staging", "to": "0.1.81", "updatedAt": at, "pid": std::process::id() }).to_string()).unwrap();
            let s = f.updater.snapshot();
            (s.busy, s.run.unwrap().phase)
        };
        assert_eq!(touched(9 * 60), (true, Phase::Running));
        assert_refused(&f.start("0.1.81"), "busy");
        assert!(!f.dir().join("args").exists(), "nothing was started");
        assert_eq!(touched(11 * 60), (false, Phase::Stalled));
        fs::write(f.dir().join("go"), "").unwrap();
        assert_eq!(f.start("0.1.81"), json!({ "ok": true }));
        wait_for("the end of the update", || !f.updater.snapshot().busy);
    }

    #[test]
    fn an_unreadable_request_is_refused() {
        let f = Fixture::new(FAKE_SCRIPT);
        for line in [
            "", "x", "[]", "{}", r#"{"op":1}"#, r#"{"op":"stop"}"#, r#"{"op":"start"}"#,
            r#"{"op":"start","version":1,"workingSessions":[]}"#, r#"{"op":"start","version":"0.1.81"}"#,
            r#"{"op":"start","version":"0.1.81","workingSessions":"a"}"#, r#"{"op":"start","version":"0.1.81","workingSessions":[1]}"#,
        ] {
            assert_refused(&f.ask(line), "bad_request");
        }
        // a request without its newline, closed on the sending side
        let mut s = f.connect();
        s.write_all(br#"{"op":"status"}"#).unwrap();
        s.shutdown(std::net::Shutdown::Write).unwrap();
        assert_eq!(reply(&mut s)["ok"], true);
    }

    #[test]
    fn a_request_that_is_too_large_is_refused_without_reading_it_all() {
        let f = Fixture::new(FAKE_SCRIPT);
        let mut s = f.connect();
        s.write_all(&vec![b' '; QUICK.bytes + 1]).unwrap();
        // no newline was sent: the refusal comes by the size (the one by the time has another message)
        let v = reply(&mut s);
        assert_refused(&v, "bad_request");
        assert!(v["message"].as_str().unwrap().contains("大きすぎる"), "{v}");
        assert_eq!(f.ask(r#"{"op":"status"}"#)["ok"], true);
    }

    #[test]
    fn silent_connections_do_not_block_the_others() {
        let f = Fixture::new(FAKE_SCRIPT);
        let mut silent: Vec<_> = (0..QUICK.connections - 1).map(|_| f.connect()).collect();
        // one place is left
        assert_eq!(f.ask(r#"{"op":"status"}"#)["ok"], true);
        // a byte now and then does not buy more time
        let mut slow = f.connect();
        let began = Instant::now();
        while slow.write_all(b" ").is_ok() && began.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(began.elapsed() < QUICK.time * 5, "{:?}", began.elapsed());
        for s in &mut silent {
            assert_refused(&reply(s), "bad_request");
        }
        // every place is free again
        for _ in 0..QUICK.connections * 2 {
            assert_eq!(f.ask(r#"{"op":"status"}"#)["ok"], true);
        }
        // all places taken: refused at once, not left waiting
        let _full: Vec<_> = (0..QUICK.connections).map(|_| f.connect()).collect();
        std::thread::sleep(Duration::from_millis(50));
        let mut s = f.connect();
        assert_refused(&reply(&mut s), "failed");
    }
}
