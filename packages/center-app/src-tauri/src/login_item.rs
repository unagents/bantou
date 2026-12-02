//! Self-registration as a launchd agent (docs/design/center-graphql-server.md #14 = A, 2.7.2).
//!
//! `SMAppService.agent(plistName:)` registers the plist inside this app's bundle
//! (`Contents/Library/LaunchAgents/<PLIST_NAME>`, see `launchd/` and `bundle.macOS.files` in tauri.conf.json).
//! Idempotent: an already registered agent is left alone, so launching the app twice never registers twice.
//! The result goes to the log (the app has no window). When the user turned the agent off in System Settings
//! (Login Items) it stays off: the app only logs that (#17: no new notification).

use crate::log;
use std::time::Duration;

/// The plist inside the bundle (`launchd/jp.grrow.bantou-center.plist`; its Label is the same without `.plist`).
pub const PLIST_NAME: &str = "jp.grrow.bantou-center.plist";

/// What to do for each state of the agent.
#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    /// Registered and enabled: nothing to do.
    Nothing,
    /// Registered but not approved (the user turned it off): not forced, only logged.
    LogDisabled,
    /// Not registered (or the plist was not found): register.
    Register,
}

/// The raw `SMAppServiceStatus` values: 0 not registered, 1 enabled, 2 requires approval, 3 not found.
pub fn action_for(status: isize) -> Action {
    match status {
        1 => Action::Nothing,
        2 => Action::LogDisabled,
        _ => Action::Register,
    }
}

/// What to do for an agent whose status is enabled: SMAppService can say enabled while launchd has no job
/// (after `launchctl bootout`), or while launchd's job can no longer be spawned (after the app was replaced by
/// another version, see `JobHealth::Broken`). In both cases nothing would run the center.
#[derive(Debug, PartialEq, Eq)]
pub enum EnabledAction {
    /// The job is in launchd and not broken: leave it to launchd's instance.
    Keep,
    /// No job in launchd, or a broken one: bootout, unregister, then register again to put it back.
    Reload,
}

pub fn action_for_enabled(health: &JobHealth) -> EnabledAction {
    match health {
        JobHealth::Missing | JobHealth::Broken => EnabledAction::Reload,
        JobHealth::Running | JobHealth::ExitedOk | JobHealth::Other => EnabledAction::Keep,
    }
}

/// After the re-register: launchd only runs the center when the job is in it now and started.
pub fn registration_after_reload(reregistered: bool, job_started: bool) -> Registration {
    if reregistered && job_started {
        Registration::Launchd
    } else {
        Registration::NotLaunchd
    }
}

/// The job's own lines of `launchctl print gui/<uid>/<label>` (the first level inside the outer `{ }`; the
/// sub-sections such as `endpoints = { … }` have `state` lines of their own and are skipped).
#[derive(Debug, Default, PartialEq, Eq, Clone)]
pub struct JobPrint {
    /// `state = running` / `not running` / `spawn scheduled` / `spawn failed` …
    pub state: Option<String>,
    /// `job state = spawn failed` (a separate line launchd adds when the spawn failed).
    pub job_state: Option<String>,
    /// The number of `last exit code = 78: EX_CONFIG`; `None` for `(never exited)` or no line.
    pub last_exit_code: Option<i64>,
    /// The items of `properties = keepalive | runatload | needs LWCR update`.
    pub properties: Vec<String>,
}

/// The property launchd sets when the job's launch constraint (LWCR) no longer fits the binary and it asked BTM to
/// repair it (2026-12-02, mac200, macOS 15.7.3: after the app was replaced, the job keeps the old BTM item).
pub const NEEDS_LWCR_UPDATE: &str = "needs LWCR update";

/// `last exit code = 78: EX_CONFIG`: how a spawn that launchd refused ends (Launch Constraint Violation after the app
/// was replaced). It can be seen before `spawn failed` and `needs LWCR update`, so it is a broken sign on its own.
pub const EX_CONFIG: i64 = 78;

impl JobPrint {
    pub fn needs_lwcr_update(&self) -> bool {
        self.properties.iter().any(|p| p == NEEDS_LWCR_UPDATE)
    }

    pub fn spawn_failed(&self) -> bool {
        self.state.as_deref() == Some("spawn failed") || self.job_state.as_deref() == Some("spawn failed")
    }

    pub fn exited_with_ex_config(&self) -> bool {
        self.last_exit_code == Some(EX_CONFIG)
    }

    /// One line for the log.
    pub fn summary(&self) -> String {
        let code = self.last_exit_code.map(|c| c.to_string()).unwrap_or_else(|| "-".to_string());
        format!(
            "state = {}, job state = {}, last exit code = {code}, properties = {}",
            self.state.as_deref().unwrap_or("-"),
            self.job_state.as_deref().unwrap_or("-"),
            if self.properties.is_empty() { "-".to_string() } else { self.properties.join(" | ") }
        )
    }
}

pub fn parse_print(output: &str) -> JobPrint {
    let mut job = JobPrint::default();
    let mut depth = 0usize;
    for line in output.lines().map(str::trim) {
        if line.starts_with('}') {
            depth = depth.saturating_sub(1);
            continue;
        }
        if depth == 1 {
            if let Some((key, value)) = line.split_once(" = ") {
                let value = value.trim();
                match key.trim() {
                    "state" if job.state.is_none() => job.state = Some(value.to_string()),
                    "job state" if job.job_state.is_none() => job.job_state = Some(value.to_string()),
                    "last exit code" if job.last_exit_code.is_none() => {
                        let digits: String = value
                            .chars()
                            .enumerate()
                            .take_while(|(i, c)| c.is_ascii_digit() || (*i == 0 && *c == '-'))
                            .map(|(_, c)| c)
                            .collect();
                        job.last_exit_code = digits.parse().ok();
                    }
                    "properties" if job.properties.is_empty() => {
                        job.properties = value.split('|').map(str::trim).filter(|p| !p.is_empty()).map(String::from).collect();
                    }
                    _ => {}
                }
            }
        }
        if line.ends_with('{') {
            depth += 1;
        }
    }
    job
}

/// How launchd's job is, from `launchctl print` (`None`: the print failed, the job is not in launchd).
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum JobHealth {
    /// Not in launchd.
    Missing,
    /// `state = running`.
    Running,
    /// Not running, `last exit code = 0` (after "stop", after it yielded the port).
    ExitedOk,
    /// `needs LWCR update` in the properties, `spawn failed`, or `last exit code = 78: EX_CONFIG`: launchd cannot
    /// spawn the binary (Launch Constraint Violation after the app was replaced) and does not recover by itself.
    Broken,
    /// Anything else (spawn scheduled, an exit code other than 0 and 78, never exited, output not readable): left as
    /// today.
    Other,
}

/// Precedence: running wins over everything; then the broken signs (even with `last exit code = 0`, the next spawn
/// would fail); then exit 0. Output that can not be read is `Other` (not reloaded on a guess).
pub fn job_health(print: Option<&str>) -> JobHealth {
    let Some(output) = print else { return JobHealth::Missing };
    let job = parse_print(output);
    if job.state.as_deref() == Some("running") {
        JobHealth::Running
    } else if job.needs_lwcr_update() || job.spawn_failed() || job.exited_with_ex_config() {
        JobHealth::Broken
    } else if job.last_exit_code == Some(0) {
        JobHealth::ExitedOk
    } else {
        JobHealth::Other
    }
}

/// How long to wait, after `needs LWCR update` is first seen, before the bootout and the new register.
///
/// mac200 (2026-12-02, macOS 15.7.3, system log): launchd sets `needs LWCR update` right after the Launch Constraint
/// Violation, but BTM writes the repaired item (a new UUID) only at the next spawn, about 10 s later. The job keeps
/// the old UUID (`copy_bundle_path(<old UUID>) error 0x6f`, exit 78) until it is booted out and registered again,
/// and a register before the repair gets the old item again (17:57: 3 s after the sign, the repair came at 17:57:26
/// with nobody to register after it; 13:18: bootout + register after the repair started). 20 s = the 10 s seen in
/// the log, twice over for margin. A fixed value: nothing in `launchctl print` says the repair is done.
pub const LWCR_REPAIR_WAIT: Duration = Duration::from_secs(20);

/// The waits of `reload_and_verify`.
#[derive(Debug, Clone, Copy)]
pub struct ReloadTiming {
    /// Between two `launchctl print`.
    pub poll: Duration,
    /// How long the first reload is watched (for the start, or for `needs LWCR update`).
    pub first_window: Duration,
    /// After `needs LWCR update` is seen, before the second reload: BTM repairs the item (`LWCR_REPAIR_WAIT`).
    pub repair_wait: Duration,
    /// How long the second reload is watched for the start (`needs LWCR update` does not end it).
    pub second_window: Duration,
}

/// Worst case (the setup of the Finder's instance is held for it): the repair sign at the end of the first window,
/// then the repair wait, one poll (`started_after_repair_wait` looks once more) and the whole second window:
/// 30 + 20 + 1 + 30 = 81 s (plus the `launchctl` calls).
pub const RELOAD_TIMING: ReloadTiming = ReloadTiming {
    poll: Duration::from_secs(1),
    first_window: Duration::from_secs(30),
    repair_wait: LWCR_REPAIR_WAIT,
    second_window: Duration::from_secs(30),
};

/// What one look at the job after a reload says.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Watch {
    /// Running on two looks in a row, or exited with 0 (launchd's instance yielded the port to another center): done.
    Started,
    /// `needs LWCR update`: launchd asked BTM to repair the item; only a new bootout + register uses it.
    RepairRequested,
    /// Not yet; look again (until the window ends).
    Wait,
}

/// `prev` is the health of the look before. One `running` alone is not taken as started: the failing spawn is a
/// real process (xpcproxy) until the codesigning check kills it, so launchd can show it running for a moment.
pub fn watch_step(prev: Option<JobHealth>, health: JobHealth, print: Option<&str>) -> Watch {
    match health {
        JobHealth::ExitedOk => Watch::Started,
        JobHealth::Running if prev == Some(JobHealth::Running) => Watch::Started,
        _ if print.map(|o| parse_print(o).needs_lwcr_update()).unwrap_or(false) => Watch::RepairRequested,
        _ => Watch::Wait,
    }
}

/// The result of `reload_and_verify`.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct ReloadResult {
    /// The (last) register succeeded.
    pub reregistered: bool,
    /// The job started (running, or exited with 0).
    pub started: bool,
    /// How many reloads were done (1 or 2).
    pub attempts: u8,
}

/// Watches the job for `window`: the end state and the last output. With `until_started`, `needs LWCR update` does
/// not end the watch (after the second reload the old sign can still be there until the job starts).
fn watch(
    window: Duration,
    poll: Duration,
    until_started: bool,
    print: &mut dyn FnMut() -> Option<String>,
    sleep: &mut dyn FnMut(Duration),
) -> (Watch, Option<String>) {
    let mut waited = Duration::ZERO;
    let mut prev = None;
    loop {
        let out = print();
        let health = job_health(out.as_deref());
        let step = watch_step(prev, health, out.as_deref());
        prev = Some(health);
        let done = match step {
            Watch::Started => true,
            Watch::RepairRequested => !until_started,
            Watch::Wait => false,
        };
        if done || waited >= window {
            return (step, out);
        }
        sleep(poll);
        waited += poll;
    }
}

/// The reload of a missing or broken job, and the check that launchd starts it (without launchd: `print` is
/// `launchctl print` (`None` = failed), `reload` is bootout + unregister + register (`Err` = register failed)).
///
/// After the app was replaced, the first spawn always fails (Launch Constraint Violation: the BTM item still has the
/// old binary's constraint); launchd then asks BTM to repair it (`needs LWCR update`). The repair runs at the next
/// spawn (about 10 s later) and the job keeps the old item, so the second reload waits `repair_wait` after the sign,
/// and then the start is waited for (up to `second_window`). If, after the repair wait, the job runs on two looks in a
/// row (`poll` apart) or exited with 0, launchd started it by itself and it is not reloaded again (a bootout would
/// stop it). At most 2 reloads; after the second, nothing more (the log says why).
pub fn reload_and_verify(
    timing: ReloadTiming,
    print: &mut dyn FnMut() -> Option<String>,
    reload: &mut dyn FnMut() -> Result<(), String>,
    sleep: &mut dyn FnMut(Duration),
    log: &mut dyn FnMut(&str),
) -> ReloadResult {
    if let Err(why) = reload() {
        log(&format!("launchd に載せ直せない: {why}"));
        return ReloadResult { reregistered: false, started: false, attempts: 1 };
    }
    let (first, out) = watch(timing.first_window, timing.poll, false, print, sleep);
    match first {
        Watch::Started => return ReloadResult { reregistered: true, started: true, attempts: 1 },
        Watch::RepairRequested => {
            log(&format!(
                "載せ直した job が起動しない（{}）。launchd が BTM に LWCR の修復を求めた。修復を {} 秒待って、もう 1 度載せ直す",
                summary_of(out.as_deref()),
                timing.repair_wait.as_secs()
            ));
            sleep(timing.repair_wait);
            // launchd may have started the job by itself during the wait (not seen on mac200, possible on other
            // macOS versions): a bootout now would stop a running center, so look before the second reload. As in
            // the watch, one `running` alone is not a start (the failing spawn can show it for a moment): a running
            // job is looked at once more after `poll`; exit 0 is enough at once.
            if started_after_repair_wait(timing.poll, print, sleep) {
                log("修復を待つ間に job が起動した。2 回目の載せ直しはしない");
                return ReloadResult { reregistered: true, started: true, attempts: 1 };
            }
        }
        Watch::Wait => log(&format!(
            "載せ直した job が {} 秒の内に起動しない（{}）。もう 1 度載せ直す",
            timing.first_window.as_secs(),
            summary_of(out.as_deref())
        )),
    }
    if let Err(why) = reload() {
        log(&format!("launchd に載せ直せない（2 回目）: {why}"));
        return ReloadResult { reregistered: false, started: false, attempts: 2 };
    }
    let (second, out) = watch(timing.second_window, timing.poll, true, print, sleep);
    if second == Watch::Started {
        log("2 回目の載せ直しで job が起動した");
        return ReloadResult { reregistered: true, started: true, attempts: 2 };
    }
    log(&format!(
        "2 回載せ直しても launchd の job が {} 秒の内に起動しない（{}）。原因は launch constraint の不一致（Launch Constraint Violation。\
         BTM の項目が入れ替える前の binary の物のまま）と見る。これ以上は載せ直さない",
        timing.second_window.as_secs(),
        summary_of(out.as_deref())
    ));
    ReloadResult { reregistered: true, started: false, attempts: 2 }
}

/// The look after the repair wait: started only when `watch_step` says so (exit 0 on the first look, or running on
/// two looks in a row, `poll` apart).
fn started_after_repair_wait(
    poll: Duration,
    print: &mut dyn FnMut() -> Option<String>,
    sleep: &mut dyn FnMut(Duration),
) -> bool {
    let out = print();
    let health = job_health(out.as_deref());
    match watch_step(None, health, out.as_deref()) {
        Watch::Started => true,
        _ if health == JobHealth::Running => {
            sleep(poll);
            let again = print();
            watch_step(Some(health), job_health(again.as_deref()), again.as_deref()) == Watch::Started
        }
        _ => false,
    }
}

fn summary_of(print: Option<&str>) -> String {
    match print {
        Some(o) => parse_print(o).summary(),
        None => "launchd に job が無い".to_string(),
    }
}

/// Whether launchd runs (or now will run) the agent.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Registration {
    /// Registered and enabled (already, or just now): launchd's instance keeps the center.
    Launchd,
    /// Registration failed, or the agent is not approved: nothing from launchd will run the center.
    NotLaunchd,
}

/// The environment value launchd sets (`XPC_SERVICE_NAME`) for a job: the label of the plist.
pub fn is_launchd_job(xpc_service_name: Option<&str>) -> bool {
    xpc_service_name == Some(PLIST_NAME.trim_end_matches(".plist"))
}

/// Whether this instance starts the center. A launchd's instance always does. Any other one (Finder) does only
/// when launchd will not run the agent; otherwise it leaves the center to launchd's instance (no double start).
pub fn should_start_center(launchd_job: bool, reg: Registration) -> bool {
    launchd_job || reg == Registration::NotLaunchd
}

/// Whether this instance takes part in the single-instance check. launchd's instance does not: the plugin makes a
/// later instance exit 0 before its `setup`, and launchd does not start a job again after a successful exit.
pub fn uses_single_instance(launchd_job: bool) -> bool {
    !launchd_job
}

/// What the instance started from Finder does once the agent is registered.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Handoff {
    /// launchd's instance runs: nothing to do.
    Running,
    /// launchd's instance does not run, but a center listens on the configured port (the desktop's own one, or an
    /// instance that started the center itself): starting another would only end at once.
    PortBusy,
    /// The job is in launchd but not running (after "stop", after it yielded the port, after a successful exit):
    /// launchd will not start it by itself, so start it (`launchctl kickstart`).
    Kickstart,
}

pub fn handoff(job_running: bool, port_in_use: bool) -> Handoff {
    if job_running {
        Handoff::Running
    } else if port_in_use {
        Handoff::PortBusy
    } else {
        Handoff::Kickstart
    }
}

/// Whether the output of `launchctl print gui/<uid>/<label>` says the job runs: its first `state = ` line.
/// (Sub-sections further down have `state` lines of their own; the job's is the first.)
pub fn running_in_print(output: &str) -> bool {
    output.lines().map(str::trim).find_map(|l| l.strip_prefix("state = ")).map(str::trim) == Some("running")
}

#[cfg(target_os = "macos")]
fn launchd_target() -> String {
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    format!("gui/{uid}/{}", PLIST_NAME.trim_end_matches(".plist"))
}

/// The output of `launchctl print gui/<uid>/<label>`; `None` when it fails (launchd has no such job).
#[cfg(target_os = "macos")]
fn print_job() -> Option<String> {
    use std::process::{Command, Stdio};
    let out = Command::new("launchctl").args(["print", &launchd_target()]).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// `launchctl bootout gui/<uid>/<label>`: takes the job out of launchd (in the user's own gui domain, no
/// authentication). `Err` is the reason for the log (also when the job was not there).
#[cfg(target_os = "macos")]
fn bootout() -> Result<(), String> {
    use std::process::{Command, Stdio};
    let out = Command::new("launchctl")
        .args(["bootout", &launchd_target()])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("launchctl を実行できない: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    Err(format!("{} {}", out.status, String::from_utf8_lossy(&out.stderr).trim()))
}

/// Whether launchd's instance runs now. Anything unreadable counts as not running: the kickstart that follows
/// does nothing to a job that runs.
#[cfg(target_os = "macos")]
pub fn job_running() -> bool {
    use std::process::{Command, Stdio};
    Command::new("launchctl")
        .args(["print", &launchd_target()])
        .stderr(Stdio::null())
        .output()
        .map(|o| o.status.success() && running_in_print(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false)
}

/// Starts launchd's instance now (`launchctl kickstart`, without `-k`: a running job is left alone).
/// `Err` is the reason for the log.
#[cfg(target_os = "macos")]
pub fn kickstart() -> Result<(), String> {
    use std::process::{Command, Stdio};
    let out = Command::new("launchctl")
        .args(["kickstart", &launchd_target()])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("launchctl を実行できない: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&out.stderr);
    Err(format!("{} {}", out.status, text.trim()))
}

#[cfg(not(target_os = "macos"))]
pub fn job_running() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn kickstart() -> Result<(), String> {
    Err("macOS 以外".to_string())
}

#[cfg(target_os = "macos")]
pub fn ensure_registered() -> Registration {
    use objc2_foundation::NSString;
    use objc2_service_management::SMAppService;

    let name = NSString::from_str(PLIST_NAME);
    // SAFETY: plain AppKit-side calls on a service object created here; no pointers are kept.
    let service = unsafe { SMAppService::agentServiceWithPlistName(&name) };
    let status = unsafe { service.status() };
    log::line(&format!("launchd の登録の状態: {status:?}"));
    match action_for(status.0) {
        Action::Nothing => {
            let health = job_health(print_job().as_deref());
            if action_for_enabled(&health) == EnabledAction::Keep {
                log::line("launchd に登録済み");
                return Registration::Launchd;
            }
            log::line(if health == JobHealth::Missing {
                "launchd に job が無い。登録を外して載せ直す"
            } else {
                "launchd の job が壊れている（needs LWCR update か spawn failed）。bootout して載せ直す"
            });
            let result = reload_and_verify(
                RELOAD_TIMING,
                &mut print_job,
                &mut || {
                    if let Err(why) = bootout() {
                        log::line(&format!("launchctl bootout: {why}"));
                    }
                    if let Err(e) = unsafe { service.unregisterAndReturnError() } {
                        log::line(&format!("launchd の登録を外せない: {}", e.localizedDescription()));
                    }
                    unsafe { service.registerAndReturnError() }.map_err(|e| e.localizedDescription().to_string())
                },
                &mut std::thread::sleep,
                &mut |l: &str| log::line(l),
            );
            let reg = registration_after_reload(result.reregistered, result.started);
            if reg == Registration::Launchd {
                log::line("launchd に載せ直した");
            } else {
                log::line("launchd の job が動かないまま。自分で center を起こす");
            }
            reg
        }
        Action::LogDisabled => {
            log::line("launchd の登録は承認待ちか無効（System Settings > Login Items で許可する）。次の login から自動では起動しない");
            Registration::NotLaunchd
        }
        Action::Register => match unsafe { service.registerAndReturnError() } {
            Ok(()) => {
                log::line("launchd に登録した");
                Registration::Launchd
            }
            Err(e) => {
                log::line(&format!("launchd に登録できない: {}", e.localizedDescription()));
                Registration::NotLaunchd
            }
        },
    }
}

#[cfg(not(target_os = "macos"))]
pub fn ensure_registered() -> Registration {
    log::line("macOS 以外では launchd に登録しない");
    Registration::NotLaunchd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_only_when_not_registered() {
        assert_eq!(action_for(0), Action::Register);
        assert_eq!(action_for(3), Action::Register);
        assert_eq!(action_for(1), Action::Nothing);
        assert_eq!(action_for(2), Action::LogDisabled);
    }

    #[test]
    fn enabled_agent_without_a_launchd_job_is_reloaded() {
        assert_eq!(action_for_enabled(&JobHealth::Missing), EnabledAction::Reload);
        assert_eq!(action_for_enabled(&JobHealth::Broken), EnabledAction::Reload);
        // A job that works is left alone (as before): running, or exited with 0 (stopped, yielded the port).
        assert_eq!(action_for_enabled(&JobHealth::Running), EnabledAction::Keep);
        assert_eq!(action_for_enabled(&JobHealth::ExitedOk), EnabledAction::Keep);
        assert_eq!(action_for_enabled(&JobHealth::Other), EnabledAction::Keep);
    }

    /// The job's part of `launchctl print`, shaped like the real output (one tab per level, sub-sections in braces).
    fn print_of(state: &str, extra: &str, properties: &str) -> String {
        format!(
            "gui/501/jp.grrow.bantou-center = {{\n\tactive count = 0\n\tpath = /Applications/bantou-center.app/Contents/Library/LaunchAgents/jp.grrow.bantou-center.plist\n\ttype = LaunchAgent\n\tstate = {state}\n\n\tprogram = /Applications/bantou-center.app/Contents/MacOS/bantou-center-app\n\tdefault environment = {{\n\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin\n\t}}\n\tendpoints = {{\n\t\tstate = running\n\t\tjob state = running\n\t}}\n{extra}\n\tdomain = gui/501 [100003]\n\tspawn type = background (5)\n\n\tproperties = {properties}\n}}\n"
        )
    }

    /// What mac200 showed after the app was replaced (2026-12-02, macOS 15.7.3): spawn failed, exit 78, needs LWCR update.
    fn broken_print() -> String {
        print_of(
            "not running",
            "\tjob state = spawn failed\n\tlast exit code = 78: EX_CONFIG\n",
            "keepalive | runatload | inferred program | needs LWCR update",
        )
    }

    #[test]
    fn print_is_read_from_the_job_s_own_lines() {
        let job = parse_print(&broken_print());
        assert_eq!(job.state.as_deref(), Some("not running"));
        // Not the `job state = running` of the endpoints section.
        assert_eq!(job.job_state.as_deref(), Some("spawn failed"));
        assert_eq!(job.last_exit_code, Some(78));
        assert!(job.needs_lwcr_update());
        assert!(job.spawn_failed());
        assert!(job.summary().contains("last exit code = 78"));
        assert!(job.summary().contains("needs LWCR update"));

        let ok = parse_print(&print_of("not running", "\tlast exit code = 0\n", "keepalive | runatload | inferred program"));
        assert_eq!(ok.last_exit_code, Some(0));
        assert_eq!(ok.job_state, None);
        assert!(!ok.needs_lwcr_update());
        assert_eq!(ok.properties, vec!["keepalive", "runatload", "inferred program"]);

        let never = parse_print(&print_of("spawn scheduled", "\tlast exit code = (never exited)\n", "runatload"));
        assert_eq!(never.last_exit_code, None);
        assert_eq!(never.state.as_deref(), Some("spawn scheduled"));
        // A sub-section's `state = running` under a job that does not run.
        assert_eq!(parse_print(&print_of("not running", "", "keepalive")).state.as_deref(), Some("not running"));
        // Only exactly `needs LWCR update` counts.
        assert!(!parse_print(&print_of("not running", "", "keepalive | needs LWCR updates")).needs_lwcr_update());
    }

    #[test]
    fn broken_or_empty_output_reads_as_nothing() {
        assert_eq!(parse_print(""), JobPrint::default());
        assert_eq!(parse_print("Could not find service \"jp.grrow.bantou-center\" in domain for user gui: 501\n"), JobPrint::default());
        // Lines outside any `{ }` are not the job's.
        assert_eq!(parse_print("\tstate = spawn failed\n\tproperties = needs LWCR update\n"), JobPrint::default());
        // Cut off in the middle: what was read is kept, nothing more.
        let cut = parse_print("gui/501/jp.grrow.bantou-center = {\n\tstate = not running\n\tlast exit code = 7");
        assert_eq!(cut.state.as_deref(), Some("not running"));
        assert_eq!(cut.last_exit_code, Some(7));
        assert_eq!(parse_print("gui/501/x = {\n\tlast exit code = EX_CONFIG\n}\n").last_exit_code, None);
        assert_eq!(job_health(Some("garbage")), JobHealth::Other);
        assert_eq!(job_health(Some("")), JobHealth::Other);
    }

    #[test]
    fn health_of_each_combination() {
        assert_eq!(job_health(None), JobHealth::Missing);
        // The state seen on mac200, and each sign on its own.
        assert_eq!(job_health(Some(&broken_print())), JobHealth::Broken);
        assert_eq!(job_health(Some(&print_of("not running", "", "keepalive | needs LWCR update"))), JobHealth::Broken);
        assert_eq!(job_health(Some(&print_of("not running", "\tjob state = spawn failed\n", "keepalive"))), JobHealth::Broken);
        assert_eq!(job_health(Some(&print_of("spawn failed", "", "keepalive"))), JobHealth::Broken);
        // Exit 78 alone (before launchd adds `spawn failed` and `needs LWCR update`) is broken too.
        assert_eq!(job_health(Some(&print_of("not running", "\tlast exit code = 78: EX_CONFIG\n", "keepalive"))), JobHealth::Broken);
        // Working jobs.
        assert_eq!(job_health(Some(&print_of("running", "\tpid = 4242\n", "keepalive | runatload"))), JobHealth::Running);
        assert_eq!(job_health(Some(&print_of("not running", "\tlast exit code = 0\n", "keepalive"))), JobHealth::ExitedOk);
        // Running wins over the signs; the signs win over exit 0 (the next spawn would fail).
        assert_eq!(
            job_health(Some(&print_of("running", "\tjob state = spawn failed\n", "keepalive | needs LWCR update"))),
            JobHealth::Running
        );
        assert_eq!(
            job_health(Some(&print_of("not running", "\tlast exit code = 0\n", "keepalive | needs LWCR update"))),
            JobHealth::Broken
        );
        assert_eq!(job_health(Some(&print_of("not running", "\tlast exit code = 1\n", "keepalive"))), JobHealth::Other);
        assert_eq!(job_health(Some(&print_of("spawn scheduled", "\tlast exit code = (never exited)\n", "runatload"))), JobHealth::Other);
    }

    #[test]
    fn exit_78_before_the_other_signs_is_broken() {
        // Right after the first spawn failed: the job is scheduled again, only the exit code tells (no mark yet).
        let early = print_of("spawn scheduled", "\tlast exit code = 78: EX_CONFIG\n", "keepalive | runatload");
        let job = parse_print(&early);
        assert!(!job.needs_lwcr_update());
        assert!(!job.spawn_failed());
        assert_eq!(job_health(Some(&early)), JobHealth::Broken);
        assert_eq!(action_for_enabled(&job_health(Some(&early))), EnabledAction::Reload);
    }

    #[test]
    fn running_after_an_exit_78_stays_running() {
        let print = print_of("running", "\tpid = 4242\n\tlast exit code = 78: EX_CONFIG\n", "keepalive | runatload");
        assert_eq!(job_health(Some(&print)), JobHealth::Running);
        assert_eq!(action_for_enabled(&job_health(Some(&print))), EnabledAction::Keep);
    }

    /// Replays a sequence of `launchctl print` results through `reload_and_verify`, without launchd.
    struct Replay {
        prints: Vec<Option<String>>,
        reloads: Vec<Result<(), String>>,
        reload_count: usize,
        slept: Duration,
        /// The time slept so far at each reload.
        slept_at_reloads: Vec<Duration>,
        lines: Vec<String>,
    }

    impl Replay {
        fn new(prints: Vec<Option<String>>, reloads: Vec<Result<(), String>>) -> Self {
            Replay { prints, reloads, reload_count: 0, slept: Duration::ZERO, slept_at_reloads: vec![], lines: vec![] }
        }

        fn run(&mut self) -> ReloadResult {
            let prints = std::cell::RefCell::new(std::mem::take(&mut self.prints).into_iter());
            let last = std::cell::RefCell::new(None::<String>);
            let reloads = std::mem::take(&mut self.reloads);
            let (mut count, slept, mut lines) = (0usize, std::cell::Cell::new(Duration::ZERO), vec![]);
            let mut slept_at_reloads = vec![];
            let result = reload_and_verify(
                RELOAD_TIMING,
                // After the listed prints, the last one stays (launchd does not change any more).
                &mut || match prints.borrow_mut().next() {
                    Some(p) => {
                        *last.borrow_mut() = p.clone();
                        p
                    }
                    None => last.borrow().clone(),
                },
                &mut || {
                    count += 1;
                    slept_at_reloads.push(slept.get());
                    reloads.get(count - 1).cloned().unwrap_or(Ok(()))
                },
                &mut |d| slept.set(slept.get() + d),
                &mut |l| lines.push(l.to_string()),
            );
            self.reload_count = count;
            self.slept = slept.get();
            self.slept_at_reloads = slept_at_reloads;
            self.lines = lines;
            result
        }
    }

    fn running() -> Option<String> {
        Some(print_of("running", "\tpid = 4242\n", "keepalive | runatload"))
    }

    #[test]
    fn a_reload_that_starts_is_done_once() {
        let mut r = Replay::new(vec![None, running()], vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 1 });
        assert_eq!(r.reload_count, 1);
        // Missing, running, running again (the second look confirms it).
        assert_eq!(r.slept, Duration::from_secs(2));
        assert!(r.lines.is_empty());
        // Exited with 0 (launchd's instance yielded the port to another center): started, no second reload.
        let mut r = Replay::new(vec![Some(print_of("not running", "\tlast exit code = 0\n", "keepalive"))], vec![]);
        assert_eq!(r.run().attempts, 1);
        assert_eq!(r.reload_count, 1);
    }

    #[test]
    fn after_the_lwcr_repair_the_job_is_reloaded_once_more() {
        // mac200: the first spawn fails, about 10 s later launchd asks for the repair, the second reload starts.
        let violation = Some(print_of("spawn scheduled", "\tlast exit code = (never exited)\n", "keepalive | runatload"));
        let mut prints = vec![violation; 10];
        prints.push(Some(broken_print()));
        // The look after the repair wait: still the sign.
        prints.push(Some(broken_print()));
        prints.push(None);
        prints.push(running());
        let mut r = Replay::new(prints, vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        // 10 polls, the repair wait, 2 polls (missing, running, running).
        assert_eq!(r.slept, Duration::from_secs(10 + 20 + 2));
        assert!(r.lines[0].contains("LWCR の修復を求めた"));
        assert!(r.lines[0].contains("last exit code = 78"));
        assert!(r.lines[1].contains("2 回目の載せ直しで job が起動した"));
    }

    #[test]
    fn a_running_seen_once_is_not_a_start() {
        // The failing spawn shows running for one look, then the repair sign: still reloaded a second time.
        let spawn_failed = Some(print_of("not running", "\tjob state = spawn failed\n", "keepalive"));
        let prints =
            vec![running(), spawn_failed.clone(), running(), spawn_failed, Some(broken_print()), Some(broken_print()), running()];
        let mut r = Replay::new(prints, vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        assert!(r.lines[0].contains("LWCR の修復を求めた"));
    }

    #[test]
    fn a_second_failure_ends_with_the_cause_in_the_log() {
        let mut r = Replay::new(vec![Some(broken_print())], vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: false, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        // The repair sign ends the first watch at once; the second one waits its whole window for the start.
        assert_eq!(r.slept, RELOAD_TIMING.repair_wait + RELOAD_TIMING.second_window);
        assert_eq!(r.slept_at_reloads, vec![Duration::ZERO, RELOAD_TIMING.repair_wait]);
        let last = r.lines.last().unwrap();
        assert!(last.contains("Launch Constraint Violation"));
        assert!(last.contains("needs LWCR update"));
        assert!(last.contains("これ以上は載せ直さない"));
        assert_eq!(registration_after_reload(true, false), Registration::NotLaunchd);
    }

    #[test]
    fn the_repair_wait_is_20_seconds_from_the_sign() {
        assert_eq!(LWCR_REPAIR_WAIT, Duration::from_secs(20));
        assert_eq!(RELOAD_TIMING.repair_wait, LWCR_REPAIR_WAIT);
        assert_eq!(RELOAD_TIMING.second_window, Duration::from_secs(30));
        // Worst case held in the setup: the sign at the end of the first window, the repair wait, one poll, the second window.
        let worst = RELOAD_TIMING.first_window
            + RELOAD_TIMING.repair_wait
            + RELOAD_TIMING.poll
            + RELOAD_TIMING.second_window;
        assert_eq!(worst, Duration::from_secs(81));
    }

    #[test]
    fn the_second_reload_comes_20_seconds_after_the_repair_sign() {
        // Exit 78 for 3 looks, then the sign: the second reload comes 20 s after the sign was seen, not before.
        let exit_78 = Some(print_of("not running", "\tlast exit code = 78: EX_CONFIG\n", "keepalive | runatload"));
        // The fifth look (after the repair wait) still sees the sign.
        let prints = vec![exit_78.clone(), exit_78.clone(), exit_78, Some(broken_print()), Some(broken_print()), running()];
        let mut r = Replay::new(prints, vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
        assert_eq!(r.slept_at_reloads, vec![Duration::ZERO, Duration::from_secs(3) + LWCR_REPAIR_WAIT]);
        assert!(r.lines[0].contains("修復を 20 秒待って"));
    }

    #[test]
    fn the_second_watch_waits_for_running_past_the_repair_sign() {
        // After the second reload the old sign is still there for a while; the watch does not end on it.
        // 1 look in the first watch, 1 after the repair wait, 7 in the second watch.
        let mut prints = vec![Some(broken_print()); 9];
        prints.push(running());
        let mut r = Replay::new(prints, vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        // First watch: 1 look (the sign). Second watch: 7 looks with the sign, running, running.
        assert_eq!(r.slept, LWCR_REPAIR_WAIT + Duration::from_secs(7 + 1));
        assert!(r.lines[1].contains("2 回目の載せ直しで job が起動した"));
    }

    #[test]
    fn a_job_started_during_the_repair_wait_is_not_reloaded_again() {
        // launchd started the job by itself while the repair was waited for (running on two looks in a row): no
        // bootout of the running center.
        let mut r = Replay::new(vec![Some(broken_print()), running(), running()], vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 1 });
        assert_eq!(r.reload_count, 1);
        // The repair wait, then one poll between the two looks.
        assert_eq!(r.slept, LWCR_REPAIR_WAIT + RELOAD_TIMING.poll);
        assert_eq!(r.lines.len(), 2);
        assert!(r.lines[0].contains("LWCR の修復を求めた"));
        assert!(r.lines[1].contains("2 回目の載せ直しはしない"));
        assert_eq!(registration_after_reload(true, true), Registration::Launchd);
        // Exited with 0 during the wait (it yielded the port to another center): the same.
        let exited_ok = Some(print_of("not running", "\tlast exit code = 0\n", "keepalive | runatload"));
        let mut r = Replay::new(vec![Some(broken_print()), exited_ok, Some(broken_print())], vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 1 });
        assert_eq!(r.reload_count, 1);
        // Exit 0 is enough on one look: no second look, no poll.
        assert_eq!(r.slept, LWCR_REPAIR_WAIT);
    }

    #[test]
    fn a_running_seen_once_after_the_repair_wait_is_still_reloaded() {
        // The failing spawn shows running for one look right after the repair wait, then fails: not a start, so the
        // second reload is still done (otherwise nobody would start the center).
        let spawn_failed = Some(print_of("not running", "\tjob state = spawn failed\n", "keepalive"));
        let prints = vec![Some(broken_print()), running(), spawn_failed, None, running()];
        let mut r = Replay::new(prints, vec![]);
        assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        // The second reload comes after the repair wait and the one poll to look at running again.
        assert_eq!(r.slept_at_reloads, vec![Duration::ZERO, LWCR_REPAIR_WAIT + RELOAD_TIMING.poll]);
        assert!(r.lines.iter().all(|l| !l.contains("2 回目の載せ直しはしない")));
        assert!(r.lines.last().unwrap().contains("2 回目の載せ直しで job が起動した"));
        // The same when the second look is the repair sign or no job at all.
        for second_look in [Some(broken_print()), None] {
            let mut r = Replay::new(vec![Some(broken_print()), running(), second_look, running()], vec![]);
            assert_eq!(r.run(), ReloadResult { reregistered: true, started: true, attempts: 2 });
            assert_eq!(r.reload_count, 2);
        }
    }

    /// mac200, 2026-12-02 17:57, replayed on a clock: the violation right after the register, the sign right after
    /// it, the BTM repair at the next spawn (about 10 s later). A register before the repair keeps the old item
    /// (exit 78, the sign, `copy_bundle_path(<old UUID>) error 0x6f`); one after it starts the job.
    #[test]
    fn the_17_57_sequence_starts_on_the_register_after_the_repair() {
        use std::cell::Cell;
        let clock = Cell::new(Duration::ZERO);
        let repair_at = Cell::new(None::<Duration>);
        let reloaded_at = Cell::new(Duration::ZERO);
        let new_item_used = Cell::new(false);
        let reload_times = std::cell::RefCell::new(vec![]);
        let exit_78 = print_of("not running", "\tlast exit code = 78: EX_CONFIG\n", "keepalive | runatload");
        let lines = std::cell::RefCell::new(vec![]);
        let result = reload_and_verify(
            RELOAD_TIMING,
            &mut || {
                let now = clock.get();
                let since = now - reloaded_at.get();
                if new_item_used.get() {
                    // Launched from the repaired item.
                    return if since >= Duration::from_secs(1) { running() } else { None };
                }
                if since < Duration::from_secs(1) {
                    return Some(print_of("spawn scheduled", "", "keepalive | runatload"));
                }
                if since < Duration::from_secs(2) {
                    // The violation: exit 78 before the sign.
                    return Some(exit_78.clone());
                }
                // The sign right after; the repair at the next spawn, about 10 s after the violation.
                if repair_at.get().is_none() {
                    repair_at.set(Some(reloaded_at.get() + Duration::from_secs(1 + 10)));
                }
                Some(broken_print())
            },
            &mut || {
                let now = clock.get();
                reload_times.borrow_mut().push(now);
                reloaded_at.set(now);
                // Only a bootout + register after the repair uses the new item.
                new_item_used.set(repair_at.get().map(|t| now >= t).unwrap_or(false));
                Ok(())
            },
            &mut |d| clock.set(clock.get() + d),
            &mut |l| lines.borrow_mut().push(l.to_string()),
        );
        assert_eq!(result, ReloadResult { reregistered: true, started: true, attempts: 2 });
        let times = reload_times.borrow();
        let repair = repair_at.get().unwrap();
        assert_eq!(times.len(), 2);
        assert!(times[1] >= repair, "second register {:?} before the repair {:?}", times[1], repair);
        // The sign is seen at 2 s; the second register 20 s after it.
        assert_eq!(times[1], Duration::from_secs(2) + LWCR_REPAIR_WAIT);
        assert!(lines.borrow().last().unwrap().contains("2 回目の載せ直しで job が起動した"));
    }

    #[test]
    fn a_job_that_never_starts_is_reloaded_once_more_after_the_window_and_then_left() {
        // No sign at all, the job never comes back: both windows are waited out, 2 reloads, no more.
        let mut r = Replay::new(vec![None], vec![]);
        let result = r.run();
        assert_eq!(result, ReloadResult { reregistered: true, started: false, attempts: 2 });
        assert_eq!(r.reload_count, 2);
        assert_eq!(r.slept, RELOAD_TIMING.first_window + RELOAD_TIMING.second_window);
        assert!(r.lines[0].contains("30 秒の内に起動しない"));
        assert!(r.lines[0].contains("launchd に job が無い"));
        assert!(r.lines[1].contains("これ以上は載せ直さない"));
    }

    #[test]
    fn a_failed_register_is_not_retried() {
        let mut r = Replay::new(vec![running()], vec![Err("Operation not permitted".into())]);
        assert_eq!(r.run(), ReloadResult { reregistered: false, started: false, attempts: 1 });
        assert_eq!(r.reload_count, 1);
        assert!(r.lines[0].contains("Operation not permitted"));
        // The second register fails.
        let mut r = Replay::new(vec![Some(broken_print())], vec![Ok(()), Err("denied".into())]);
        assert_eq!(r.run(), ReloadResult { reregistered: false, started: false, attempts: 2 });
        assert!(r.lines.last().unwrap().contains("2 回目"));
    }

    #[test]
    fn watch_step_of_each_state() {
        let b = broken_print();
        // Running counts only on the second look in a row.
        assert_eq!(watch_step(None, JobHealth::Running, None), Watch::Wait);
        assert_eq!(watch_step(Some(JobHealth::Broken), JobHealth::Running, None), Watch::Wait);
        assert_eq!(watch_step(Some(JobHealth::Running), JobHealth::Running, None), Watch::Started);
        assert_eq!(watch_step(None, JobHealth::ExitedOk, None), Watch::Started);
        assert_eq!(watch_step(None, JobHealth::Broken, Some(&b)), Watch::RepairRequested);
        // spawn failed without the repair sign: wait for it (launchd asks for it about 10 s later).
        let failed = print_of("not running", "\tjob state = spawn failed\n", "keepalive");
        assert_eq!(watch_step(None, job_health(Some(&failed)), Some(&failed)), Watch::Wait);
        assert_eq!(watch_step(None, JobHealth::Missing, None), Watch::Wait);
        assert_eq!(watch_step(None, JobHealth::Other, Some("")), Watch::Wait);
    }

    #[test]
    fn reload_counts_as_launchd_only_when_the_job_is_back() {
        assert_eq!(registration_after_reload(true, true), Registration::Launchd);
        assert_eq!(registration_after_reload(true, false), Registration::NotLaunchd);
        assert_eq!(registration_after_reload(false, true), Registration::NotLaunchd);
        assert_eq!(registration_after_reload(false, false), Registration::NotLaunchd);
    }

    #[test]
    fn launchd_job_is_known_by_its_label() {
        assert!(is_launchd_job(Some("jp.grrow.bantou-center")));
        assert!(!is_launchd_job(Some("application.jp.grrow.bantou-center.123.456")));
        assert!(!is_launchd_job(Some("0")));
        assert!(!is_launchd_job(None));
    }

    #[test]
    fn launchd_instance_is_outside_the_single_instance_check() {
        // launchd's instance must reach `setup` even while the instance started from Finder is alive.
        assert!(!uses_single_instance(true));
        assert!(uses_single_instance(false));
    }

    #[test]
    fn finder_instance_starts_launchd_instance_only_when_no_center_runs() {
        assert_eq!(handoff(true, true), Handoff::Running);
        assert_eq!(handoff(true, false), Handoff::Running);
        // Not running, but a center holds the port: a second one is not started.
        assert_eq!(handoff(false, true), Handoff::PortBusy);
        // After "stop" (exit 0, the job stays in launchd): opening the app starts it again.
        assert_eq!(handoff(false, false), Handoff::Kickstart);
    }

    #[test]
    fn running_is_read_from_the_first_state_line() {
        let running = "gui/501/jp.grrow.bantou-center = {\n\tactive count = 1\n\tstate = running\n\tpid = 4242\n\tendpoints = {\n\t\tstate = not running\n\t}\n}\n";
        assert!(running_in_print(running));
        let stopped = "gui/501/jp.grrow.bantou-center = {\n\tactive count = 0\n\tstate = not running\n\tlast exit code = 0\n\tsub = {\n\t\tstate = running\n\t}\n}\n";
        assert!(!running_in_print(stopped));
        // The shape of the real output: the job's own lines are indented with one tab, and its `state` is the
        // first `state = ` line (after `active count`, `path`, `type`).
        let real = "gui/501/jp.grrow.bantou-center = {\n\tactive count = 1\n\tpath = /Applications/bantou-center.app/Contents/Library/LaunchAgents/jp.grrow.bantou-center.plist\n\ttype = LaunchAgent\n\tstate = running\n\n\tprogram = /Applications/bantou-center.app/Contents/MacOS/bantou-center-app\n\tdefault environment = {\n\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin\n\t}\n\n\tdomain = gui/501 [100003]\n\trunning = 1\n\tpid = 4242\n\timmediate reason = speculative\n\tforks = 1\n\texecs = 1\n\tspawn type = background (5)\n\n\tproperties = keepalive | runatload | inferred program\n}\n";
        assert!(running_in_print(real));
        assert!(!running_in_print(&real.replace("\tstate = running", "\tstate = not running")));
        assert!(!running_in_print("\tstate = spawn scheduled\n"));
        assert!(!running_in_print(""));
    }

    #[test]
    fn finder_instance_starts_the_center_only_when_launchd_will_not() {
        // launchd's own instance: always.
        assert!(should_start_center(true, Registration::Launchd));
        assert!(should_start_center(true, Registration::NotLaunchd));
        // Finder's instance: leaves it to launchd once registered; starts it itself when registration failed.
        assert!(!should_start_center(false, Registration::Launchd));
        assert!(should_start_center(false, Registration::NotLaunchd));
    }
}
