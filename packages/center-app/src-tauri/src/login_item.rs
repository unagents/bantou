//! Self-registration as a launchd agent (docs/design/center-graphql-server.md #14 = A, 2.7.2).
//!
//! `SMAppService.agent(plistName:)` registers the plist inside this app's bundle
//! (`Contents/Library/LaunchAgents/<PLIST_NAME>`, see `launchd/` and `bundle.macOS.files` in tauri.conf.json).
//! Idempotent: an already registered agent is left alone, so launching the app twice never registers twice.
//! The result goes to the log (the app has no window). When the user turned the agent off in System Settings
//! (Login Items) it stays off: the app only logs that (#17: no new notification).

use crate::log;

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
/// (after `launchctl bootout`), and then nothing would run the center.
#[derive(Debug, PartialEq, Eq)]
pub enum EnabledAction {
    /// The job is in launchd: leave it to launchd's instance.
    Keep,
    /// No job in launchd: unregister, then register again to put it back.
    Reload,
}

pub fn action_for_enabled(job_in_launchd: bool) -> EnabledAction {
    if job_in_launchd {
        EnabledAction::Keep
    } else {
        EnabledAction::Reload
    }
}

/// After the re-register: launchd only runs the center when the job is in it now.
pub fn registration_after_reload(reregistered: bool, job_in_launchd: bool) -> Registration {
    if reregistered && job_in_launchd {
        Registration::Launchd
    } else {
        Registration::NotLaunchd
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

/// Whether launchd has the job: only the exit status of `launchctl print gui/<uid>/<label>` (output unused).
#[cfg(target_os = "macos")]
fn job_in_launchd() -> bool {
    use std::process::{Command, Stdio};
    Command::new("launchctl")
        .args(["print", &launchd_target()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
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
            if action_for_enabled(job_in_launchd()) == EnabledAction::Keep {
                log::line("launchd に登録済み");
                return Registration::Launchd;
            }
            log::line("launchd に job が無い。登録を外して載せ直す");
            if let Err(e) = unsafe { service.unregisterAndReturnError() } {
                log::line(&format!("launchd の登録を外せない: {}", e.localizedDescription()));
            }
            let reregistered = match unsafe { service.registerAndReturnError() } {
                Ok(()) => true,
                Err(e) => {
                    log::line(&format!("launchd に載せ直せない: {}", e.localizedDescription()));
                    false
                }
            };
            let reg = registration_after_reload(reregistered, job_in_launchd());
            if reg == Registration::Launchd {
                log::line("launchd に載せ直した");
            } else {
                log::line("launchd に job が無いまま。自分で center を起こす");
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
        assert_eq!(action_for_enabled(true), EnabledAction::Keep);
        assert_eq!(action_for_enabled(false), EnabledAction::Reload);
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
