//! "Update the center" (docs/design/center-update-button.md): what the menu bar, the confirmation window and the socket share.
//!
//! `Updater` holds the result of the last look at GitHub and knows whether an update runs. It asks GitHub only in
//! `check`, and replaces nothing itself: `start` copies the updater out of the app and starts it (`update_run.rs`). One
//! update at a time. How it went is in `status.json`, also for the app that comes up after the replacement.

use crate::update_release::{self, Latest, Version};
use crate::update_run::{self, Phase, Run};
use crate::{center_query, clock, log, service, tray, update_socket};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// How long `start` waits for the updater's first report, so that a client that asks right after it sees this run.
const FIRST_REPORT: Duration = Duration::from_secs(3);
/// How long an ended update is still followed while its updater is there, in looks of `FOLLOW_EVERY`. Not for ever: its
/// pid may be another process by now.
const LOOKS_AFTER_END: u32 = 120;
const FOLLOW_EVERY: Duration = Duration::from_secs(1);

/// The last look at GitHub.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    pub at: i64,
    /// The error is the reason for the user: not reached, not readable, or a newer release that cannot be installed.
    pub result: Result<Latest, String>,
}

/// Why an update was not started: the `code` and the `message` of the socket's answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub message: String,
}

fn refuse(code: &'static str, message: impl Into<String>) -> Refusal {
    Refusal { code, message: message.into() }
}

/// Why the updater ended without a report, by its exit code (scripts/update-center.sh). `end`: the status in words.
fn silent_end(code: Option<i32>, end: &str) -> Refusal {
    match code {
        Some(2) => refuse("failed", format!("入れ替え役が、更新の置き場（state dir）を使えなかった（{end}）")),
        Some(3) => refuse("busy", "別の更新が動いている。終わるまで、次は始められない"),
        _ => refuse("failed", format!("入れ替え役が、結果を書かずに終わった（{end}）")),
    }
}

#[derive(Default)]
struct State {
    /// The version of the running center, as it last said itself.
    center: Option<Version>,
    checked: Option<Checked>,
    checking: bool,
    /// The updater this app started runs (or is being started).
    helper: bool,
    /// `status.json` as it was before the last start: as long as it is unchanged, it is about an earlier run.
    before: Option<Option<String>>,
    /// The updater ended without a report.
    helper_error: Option<Refusal>,
}

/// Everything the texts of the menu and the window are made from.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub app: Version,
    pub center: Option<Version>,
    pub checked: Option<Checked>,
    pub checking: bool,
    pub busy: bool,
    pub run: Option<Run>,
    pub helper_error: Option<String>,
}

impl Snapshot {
    /// Whether `version` is newer than what is in use here: the app, or the center when that is an older one.
    fn is_newer(&self, version: Version) -> bool {
        version > self.app || self.center.is_some_and(|c| version > c)
    }

    /// The release the last look found, when it is newer.
    pub fn newer(&self) -> Option<&Latest> {
        self.checked.as_ref().and_then(|c| c.result.as_ref().ok()).filter(|l| self.is_newer(l.version))
    }
}

type Fetch = Box<dyn Fn() -> Result<String, String> + Send + Sync>;

pub struct Updater {
    app_version: Version,
    dir: PathBuf,
    /// The updater inside the app.
    script: PathBuf,
    /// The answer of GitHub.
    fetch: Fetch,
    /// Called (without the lock) after every change.
    changed: Box<dyn Fn() + Send + Sync>,
    state: Mutex<State>,
    check_done: Condvar,
}

/// A run in the middle of its work that was not touched for this long is a stopped one (as in the center).
const STALE_RUN_SECS: i64 = 10 * 60;

/// The center (packages/center `STALE_RUN_MS`) also calls a run stopped when it was not touched for 10 minutes, even if
/// its pid is alive (a pid can be used again). Both sides must agree.
fn untouched(run: &Run, now: i64) -> bool {
    run.phase == Phase::Running && run.updated_at.is_some_and(|t| now - t > STALE_RUN_SECS)
}

impl Updater {
    pub fn new(app_version: Version, dir: PathBuf, script: PathBuf, fetch: Fetch, changed: Box<dyn Fn() + Send + Sync>) -> Self {
        Updater { app_version, dir, script, fetch, changed, state: Mutex::default(), check_done: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn status_text(&self) -> Option<String> {
        fs::read_to_string(self.dir.join(update_run::STATUS_NAME)).ok()
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snapshot_of(&self.lock())
    }

    fn snapshot_of(&self, s: &State) -> Snapshot {
        let text = self.status_text();
        // The report of the run before is not the one of the run that just started (or that never reported).
        let stale = s.before.as_ref().is_some_and(|before| *before == text);
        let mut run = text.filter(|_| !stale).and_then(|t| update_run::parse_run(&t, update_run::pid_alive));
        if let Some(r) = run.as_mut().filter(|r| untouched(r, clock::now())) {
            r.phase = Phase::Stalled;
        }
        Snapshot {
            app: self.app_version,
            center: s.center,
            checked: s.checked.clone(),
            checking: s.checking,
            busy: s.helper || run.as_ref().is_some_and(|r| r.phase == Phase::Running),
            run,
            helper_error: s.helper_error.as_ref().map(|r| r.message.clone()),
        }
    }

    pub fn set_center_version(&self, version: Version) {
        self.lock().center = Some(version);
        (self.changed)();
    }

    /// Asks GitHub for the latest release. A call during another one waits for that one's result.
    pub fn check(&self) -> Result<(), String> {
        let mut s = self.lock();
        if s.checking {
            s = self.check_done.wait_while(s, |s| s.checking).unwrap_or_else(|e| e.into_inner());
        } else {
            s.checking = true;
            drop(s);
            (self.changed)();
            let mut result = (self.fetch)().and_then(|body| update_release::parse_latest(&body));
            s = self.lock();
            // A newer release that cannot be installed is nothing to offer.
            if let Ok(Latest { version, dmg: Err(why) }) = &result {
                if self.snapshot_of(&s).is_newer(*version) {
                    result = Err(why.clone());
                }
            }
            s.checked = Some(Checked { at: clock::now(), result });
            s.checking = false;
            self.check_done.notify_all();
        }
        let result = s.checked.as_ref().map_or(Ok(()), |c| c.result.as_ref().map(|_| ()).map_err(Clone::clone));
        drop(s);
        (self.changed)();
        result
    }

    /// Starts the update to `version`, which must be the one the last look found (the one the user saw).
    /// `working` are the names of the sessions at work, for the record of the run.
    pub fn start(self: &Arc<Self>, version: &str, working: &[String]) -> Result<(), Refusal> {
        legacy_update_allowed(service::managing()).map_err(|why| refuse("unsupported", why))?;
        let mut s = self.lock();
        let now = self.snapshot_of(&s);
        if now.busy {
            return Err(refuse("busy", "更新の途中。終わるまで、次は始められない"));
        }
        let latest = match &now.checked {
            None => return Err(refuse("not_checked", "まだ「更新を確認」をしていない")),
            Some(Checked { result: Err(why), .. }) => return Err(refuse("not_checked", format!("最後の「更新を確認」が通っていない: {why}"))),
            Some(Checked { result: Ok(latest), .. }) => latest,
        };
        if latest.version.to_string() != version {
            return Err(refuse("version_mismatch", format!("確かめた版（{version}）と、確認で見つけた版（{}）が違う", latest.version)));
        }
        if !now.is_newer(latest.version) {
            return Err(refuse("not_newer", format!("{version} は、今の版より新しくない")));
        }
        let dmg = latest.dmg.clone().map_err(|why| refuse("failed", why))?;
        let args = update_run::script_args(latest.version, &dmg, working);
        // From here on this is the one update: set before the lock is given back.
        let before = self.status_text();
        s.helper = true;
        s.before = Some(before.clone());
        s.helper_error = None;
        drop(s);

        let child = update_run::copy_script(&self.script, &self.dir)
            .map_err(|e| format!("入れ替え役（{}）を写せない: {e}", update_run::SCRIPT_NAME))
            .and_then(|copy| update_run::launch(&copy, &args).map_err(|e| format!("入れ替え役を起動できない: {e}")));
        let mut child = match child {
            Ok(c) => c,
            Err(why) => {
                let refusal = refuse("failed", why);
                self.helper_ended(Some(refusal.clone()));
                return Err(refusal);
            }
        };
        log::line(&format!("center の更新を始めた: {} → {version}（入れ替え役の pid={}）", now.app, child.id()));
        // Waited for: an ended child that nobody waits for keeps its pid and would look alive.
        let me = self.clone();
        std::thread::spawn(move || {
            let status = child.wait();
            let end = status.as_ref().map(|s| s.to_string()).unwrap_or_else(|e| e.to_string());
            log::line(&format!("center の更新の入れ替え役が終わった: {end}"));
            let silent = me.lock().before == Some(me.status_text());
            me.helper_ended(silent.then(|| silent_end(status.ok().and_then(|s| s.code()), &end)));
        });
        self.follow();

        let end = Instant::now() + FIRST_REPORT;
        while Instant::now() < end && self.status_text() == before {
            if let Some(refusal) = self.lock().helper_error.clone() {
                return Err(refusal);
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }

    fn helper_ended(&self, error: Option<Refusal>) {
        let mut s = self.lock();
        s.helper = false;
        if let Some(refusal) = &error {
            log::line(&format!("center を更新できない: {}", refusal.message));
            // `status.json` is the report of the update that runs: shown, not taken for an earlier one.
            if refusal.code == "busy" {
                s.before = None;
            }
        }
        s.helper_error = error;
        drop(s);
        (self.changed)();
    }

    /// Reports the changes of a running update until it ends. Also at the start of the app: the updater that replaced
    /// the app before is still checking this one, and can add a message after it called it a success.
    pub fn follow(self: &Arc<Self>) {
        let me = self.clone();
        std::thread::spawn(move || {
            let mut ended = 0;
            while ended < LOOKS_AFTER_END {
                let s = me.snapshot();
                (me.changed)();
                if !s.busy {
                    if !s.run.is_some_and(|r| r.alive) {
                        return;
                    }
                    ended += 1;
                }
                std::thread::sleep(FOLLOW_EVERY);
            }
        });
    }

    /// The answer of the socket to `status`.
    pub fn status(&self) -> Value {
        let s = self.snapshot();
        let found = s.checked.as_ref().and_then(|c| c.result.as_ref().ok().map(|l| (l.version.to_string(), clock::iso8601(c.at))));
        let (latest, at) = found.unzip();
        json!({
            "appVersion": s.app.to_string(),
            "latestVersion": latest,
            "checkedAt": at,
            "checking": s.checking,
            "run": s.run.map(|r| r.raw),
        })
    }
}

/// The old DMG helper controls a LaunchAgent and must never replace a system installation.
/// System updates stay unavailable until the shared management API is connected; no pkg fallback.
fn legacy_update_allowed(system_service: bool) -> Result<(), String> {
    if system_service {
        Err("system service の更新は共通管理 API が未接続のため使えない。旧 DMG 更新・pkg の自動起動は行わない".into())
    } else {
        Ok(())
    }
}

/// Makes the `Updater` of the app and puts it into the app's state (`of`).
pub fn setup(app: &AppHandle) -> Result<(), String> {
    legacy_update_allowed(service::managing())?;
    let version = env!("CARGO_PKG_VERSION");
    let version = Version::parse(version).ok_or_else(|| format!("app の版を読めない: {version}"))?;
    let script = app.path().resource_dir().map_err(|e| e.to_string())?.join(update_run::SCRIPT_NAME);
    let handle = app.clone();
    app.manage(Arc::new(Updater::new(
        version,
        log::state_dir().join(update_run::DIR_NAME),
        script,
        Box::new(|| update_release::fetch(update_release::LATEST_URL)),
        Box::new(move || tray::refresh(&handle)),
    )));
    Ok(())
}

/// The `Updater` of the app (`None`: `setup` failed, there is no update here).
pub fn of(app: &AppHandle) -> Option<Arc<Updater>> {
    app.try_state::<Arc<Updater>>().map(|u| u.inner().clone())
}

/// Once the app keeps the center: opens the socket, and shows the end of the update that brought this app.
pub fn begin(app: &AppHandle) {
    let Some(updater) = of(app) else { return };
    update_socket::open(updater.dir.clone(), updater.clone());
    updater.follow();
    learn_center_version(app);
}

/// Asks the center that was just started for its version, until it answers (its start takes some seconds).
pub fn learn_center_version(app: &AppHandle) {
    let Some(updater) = of(app) else { return };
    std::thread::spawn(move || {
        let mut last = String::new();
        for _ in 0..30 {
            std::thread::sleep(Duration::from_secs(2));
            match center_query::ask() {
                Ok(info) => return updater.set_center_version(info.version),
                Err(why) => last = why,
            }
        }
        log::line(&format!("center の版を確かめられない: {last}"));
    });
}

/// The menu's "更新を確認".
pub fn check_from_menu(app: &AppHandle) {
    let Some(updater) = of(app) else { return };
    std::thread::spawn(move || {
        if let Ok(info) = center_query::ask() {
            updater.set_center_version(info.version);
        }
        match updater.check() {
            Ok(()) => log::line("更新を確認した"),
            Err(why) => log::line(&format!("更新を確認できない: {why}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_installations_never_use_the_legacy_dmg_updater() {
        assert!(legacy_update_allowed(false).is_ok());
        let why = legacy_update_allowed(true).unwrap_err();
        assert!(why.contains("共通管理 API"));
        assert!(why.contains("旧 DMG 更新・pkg の自動起動は行わない"));
    }

    #[test]
    fn the_exit_code_of_a_silent_updater_tells_why() {
        let busy = silent_end(Some(3), "exit status: 3");
        assert_eq!(busy.code, "busy");
        assert!(busy.message.contains("別の更新が動いている"), "{busy:?}");
        let no_dir = silent_end(Some(2), "exit status: 2");
        assert_eq!(no_dir.code, "failed");
        assert!(no_dir.message.contains("state dir") && no_dir.message.contains("exit status: 2"), "{no_dir:?}");
        // any other code, and an end by a signal (no code)
        for (code, end) in [(Some(0), "exit status: 0"), (Some(1), "exit status: 1"), (Some(4), "exit status: 4"), (None, "signal: 9 (SIGKILL)")] {
            let other = silent_end(code, end);
            assert_eq!(other.code, "failed", "{end}");
            assert!(other.message.contains("結果を書かずに終わった") && other.message.contains(end), "{other:?}");
        }
    }

    #[test]
    fn a_run_is_stopped_after_ten_minutes_without_a_touch() {
        const AT: i64 = 1_796_699_045;
        let run = |state: &str, at: &str, alive: bool| update_run::parse_run(&format!(r#"{{"state":"{state}","updatedAt":"{at}","pid":5}}"#), |_| alive).unwrap();
        let at = clock::iso8601(AT);
        let running = run("downloading", &at, true);
        for (after, stopped) in [(0, false), (599, false), (600, false), (601, true), (86_400, true), (-3600, false)] {
            assert_eq!(untouched(&running, AT + after), stopped, "{after}");
        }
        // an end stays the end, a dead updater is stopped already, and without a time nothing is said
        for other in [run("succeeded", &at, true), run("failed", &at, false), run("downloading", &at, false), run("downloading", "", true)] {
            assert!(!untouched(&other, AT + 86_400), "{other:?}");
        }
    }
}
