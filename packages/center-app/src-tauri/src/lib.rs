//! bantou-center.app: the windowless app (the "server" form (b) of the center, docs/design/center-graphql-server.md 2.7).
//!
//! Started, it keeps one center process running (`center.rs`) and registers itself as a launchd
//! agent (`login_item.rs`, #14 = A). No Dock icon (#15 = X): the app is the parent of the center,
//! with a menu bar item (`tray.rs`) whose "settings" entry opens the settings window (`settings_window.rs`), made on demand.
//! The same menu updates the center (`update.rs`; the other window, `update_window.rs`, confirms it), and so does the
//! desktop, through the center and the app's socket (`update_socket.rs`): only when the user presses it.
//! launchd restarts the app after an abnormal exit (KeepAlive). When the center ends, the app ends with 0 if another
//! center uses the configured port now (it yields, no restart loop, #16), and with 1 otherwise (launchd restarts it).
//! An instance started from Finder, once registered, leaves the center to launchd's instance and exits 0: it first
//! looks whether that instance runs, and starts it (`launchctl kickstart`) when it does not (`login_item::handoff`).
//! launchd's instance takes no part in the single-instance check (`login_item::uses_single_instance`).

mod center;
mod center_query;
mod clock;
mod log;
mod login_item;
mod service;
mod settings;
mod settings_window;
mod tray;
mod update;
mod update_release;
mod update_run;
mod update_socket;
mod update_view;
mod update_window;

use std::sync::atomic::{AtomicI32, Ordering};
use tauri::RunEvent;

/// System service mode never starts or stops the center. The GUI only manages the LaunchDaemon.
fn supervise_center(system_service: bool) -> bool {
    !system_service
}

pub fn run() {
    let system_service = service::managing();
    let launchd_job = !system_service && login_item::is_launchd_job(std::env::var("XPC_SERVICE_NAME").ok().as_deref());
    let mut builder = tauri::Builder::default();
    // A second launch from Finder does nothing (#16). launchd's instance is left out: the plugin exits 0 before
    // `setup` when another instance holds its socket, and the instance started from Finder holds it while it
    // registers the agent. launchd's instance would end there and never be started again (KeepAlive is
    // `SuccessfulExit: false`), with no center at all.
    if login_item::uses_single_instance(launchd_job) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|_app, _argv, _cwd| {}));
    }
    let app = builder
        .invoke_handler(tauri::generate_handler![
            settings_window::settings_load,
            settings_window::settings_save,
            settings_window::center_restart,
            update_window::update_load,
            update_window::update_start,
            update_window::update_progress,
            update_window::update_close
        ])
        .setup(move |app| {
            // No Dock icon, no menu bar of its own.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            if system_service {
                log::line("start（system service の管理専用。center は起動しない。閉じても止めない）");
                if let service::Mode::System(mode) = service::installed_mode() {
                    if let Err(why) = &mode.manifest {
                        log::line(why);
                    }
                }
            } else {
                log::line(if launchd_job { "start（launchd の instance）" } else { "start" });
                let reg = login_item::ensure_registered();
                if !login_item::should_start_center(launchd_job, reg) && hand_over_to_launchd() {
                    std::process::exit(0);
                }
            }
            if let Err(why) = update::setup(app.handle()) {
                log::line(&format!("center の更新を使えない: {why}"));
            }
            tray::setup(app.handle());
            if supervise_center(system_service) {
                center::start(app.handle().clone());
                update::begin(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building bantou-center");

    // `app.exit(code)` only ends the event loop: tauri-runtime-wry sets `ControlFlow::Exit` and drops `code`,
    // so the process would end with 0 (launchd then sees a successful exit and does not restart). The code is
    // kept here and the process ends with it after the loop (`run_return`, not `run`).
    app.run_return(|_app, event| match event {
        // No window exists most of the time (closing the window leaves none), so the runtime would quit on
        // its own: only an explicit exit (`code` set) quits.
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
            } else {
                remember_exit_code(&EXIT_CODE, code);
            }
        }
        RunEvent::Exit => {
            if supervise_center(service::managing()) {
                center::stop();
            } else {
                log::line("終了する。system service の center は止めない");
            }
        }
        _ => {}
    });
    std::process::exit(EXIT_CODE.load(Ordering::SeqCst));
}

/// The instance started from Finder, with the agent registered: makes sure launchd's instance runs the center.
/// Returns false when it could not (this instance then starts the center itself).
fn hand_over_to_launchd() -> bool {
    let port = center::configured_port();
    let (done, line) = hand_over(login_item::job_running(), center::port_in_use(port), port, login_item::kickstart);
    log::line(&line);
    done
}

/// The handoff without launchd: whether launchd's instance has the center now, and the line for the log.
/// `kickstart` is only called when nothing runs.
fn hand_over(job_running: bool, port_in_use: bool, port: u16, kickstart: impl FnOnce() -> Result<(), String>) -> (bool, String) {
    match login_item::handoff(job_running, port_in_use) {
        login_item::Handoff::Running => (true, "launchd の instance が動いている。任せて終わる".to_string()),
        login_item::Handoff::PortBusy => {
            (true, format!("launchd の instance は動いていないが、port {port} に center が居る。起こさずに終わる"))
        }
        login_item::Handoff::Kickstart => match kickstart() {
            Ok(()) => (true, "launchd の instance が動いていない。launchctl kickstart で起こした。任せて終わる".to_string()),
            Err(why) => (false, format!("launchd の instance を起こせない（launchctl kickstart: {why}）。自分で center を起こす")),
        },
    }
}

/// The end status of the process, set by the explicit exit (`app.exit(code)`).
static EXIT_CODE: AtomicI32 = AtomicI32::new(0);

/// Keeps the code of an explicit exit (`None`: not an explicit exit, nothing kept).
fn remember_exit_code(slot: &AtomicI32, code: Option<i32>) {
    if let Some(c) = code {
        slot.store(c, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_kickstart_leaves_the_center_to_this_instance() {
        let never = || -> Result<(), String> { panic!("no kickstart while a center runs") };
        // launchd's instance runs, or a center holds the port: handed over, nothing started.
        assert!(hand_over(true, false, 7910, never).0);
        let (done, line) = hand_over(false, true, 7920, never);
        assert!(done);
        assert!(line.contains("port 7920"));
        // Nothing runs: kickstart. Done = handed over (this instance exits).
        let (done, line) = hand_over(false, false, 7910, || Ok(()));
        assert!(done);
        assert!(line.contains("kickstart で起こした"));
        // Kickstart failed: not handed over (this instance starts the center), with the reason in the log.
        let (done, line) = hand_over(false, false, 7910, || Err("exit status: 113 Could not find service".into()));
        assert!(!done);
        assert!(line.contains("exit status: 113 Could not find service"));
        assert!(line.contains("自分で center を起こす"));
    }

    #[test]
    fn system_service_does_not_start_or_stop_the_center() {
        assert!(!supervise_center(true));
        assert!(supervise_center(false));
    }

    #[test]
    fn explicit_exit_code_is_kept_for_the_process_end() {
        let slot = AtomicI32::new(0);
        remember_exit_code(&slot, None);
        assert_eq!(slot.load(Ordering::SeqCst), 0);
        remember_exit_code(&slot, Some(1));
        assert_eq!(slot.load(Ordering::SeqCst), 1);
        // The code the app picks after the center ended is what the process ends with.
        remember_exit_code(&slot, Some(center::exit_code_after_center(false)));
        assert_eq!(slot.load(Ordering::SeqCst), 1);
        remember_exit_code(&slot, Some(center::exit_code_after_center(true)));
        assert_eq!(slot.load(Ordering::SeqCst), 0);
    }
}
