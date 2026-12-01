//! How this process was launched (macOS), and the relaunch through LaunchServices.
//!
//! macOS attributes the Local Network privilege of a process to its "responsible process" (Apple TN3179).
//! An app started by LaunchServices (Finder, Dock, `open`) is responsible for itself. A process spawned directly
//! by another one inherits that one's responsible process. Tauri's `relaunch()` spawns the new app's executable
//! as a direct child of the old app and exits: the new app, and every child of it (center, pty-wrapper, claude,
//! node, bun), is then under a responsible process that no longer exists, and macOS silently drops the LAN
//! connections of the children (`EHOSTUNREACH`). Record and sources: `docs/ops/desktop-signing.md`.
//!
//! Two things here:
//! - the restart after an update goes through LaunchServices (`/usr/bin/open -n <bundle>`), see `relaunch_app`;
//! - at start, a process that finds itself under a responsible process that is gone (it was started by a version
//!   that still restarts the old way) starts itself again through LaunchServices, once (`check_at_start`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

/// Set (through `open --env`) on the instance a relaunch started: that instance never relaunches again.
pub const RELAUNCHED_ENV: &str = "BANTOU_RELAUNCHED";

/// What the process knows about its own launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// The executable is inside an app bundle (`X.app/Contents/MacOS/`). A dev build is not.
    pub in_bundle: bool,
    /// `RELAUNCHED_ENV` was set: this instance is already the result of a relaunch.
    pub relaunched: bool,
    pub pid: i32,
    pub parent: i32,
    /// The responsible process (None: the OS did not tell).
    pub responsible: Option<i32>,
    /// Whether the responsible process still exists.
    pub responsible_alive: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Started the normal way (or nothing is known): go on.
    Continue,
    /// Under the responsibility of a process that is gone or going: start again through LaunchServices and exit.
    Relaunch,
    /// The same, but this instance is already a relaunched one: go on and tell the user.
    Blocked,
}

/// Whether the responsibility for this process lies with a process that started it directly and does not stay.
/// The responsible process is another one, and any of:
/// - it is gone;
/// - it is the direct parent: an app that spawned this executable itself (what Tauri's restart does just before
///   it exits; any other app that spawns the executable directly is treated the same);
/// - the parent is launchd (pid 1): the process that spawned this one has ended. The old app that has exited
///   but is not reaped yet still answers `kill(pid, 0)`, and its pid may have been taken by another process, so
///   "gone" alone would miss those. (Also true for a launch from a terminal with `nohup` after the shell closed:
///   that one is started again once, which does no harm.)
/// A plain launch from a terminal is none of these: the responsible process is the terminal app, it is alive,
/// and the parent is a shell.
fn orphaned(l: &Launch) -> bool {
    match l.responsible {
        Some(r) if r > 0 && r != l.pid => !l.responsible_alive || r == l.parent || l.parent == 1,
        _ => false,
    }
}

pub fn decide(l: &Launch) -> Decision {
    if !l.in_bundle || !orphaned(l) {
        Decision::Continue
    } else if l.relaunched {
        Decision::Blocked
    } else {
        Decision::Relaunch
    }
}

/// The app bundle of an executable: `<X>.app` for `<X>.app/Contents/MacOS/<exe>`, else None (a dev build).
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let ok = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension().map(|e| e == "app").unwrap_or(false);
    ok.then(|| bundle.to_path_buf())
}

/// The arguments of `/usr/bin/open` that start a new instance of the bundle, marked as relaunched, with the
/// arguments this process was started with (`args`: without the executable).
pub fn open_args(bundle: &Path, args: &[OsString]) -> Vec<OsString> {
    let mut out: Vec<OsString> =
        vec!["-n".into(), bundle.as_os_str().to_os_string(), "--env".into(), format!("{RELAUNCHED_ENV}=1").into()];
    if !args.is_empty() {
        out.push("--args".into());
        out.extend(args.iter().cloned());
    }
    out
}

/// Asks LaunchServices for a new instance of the bundle. `Ok` once `open` has handed the request over.
fn open_bundle(bundle: &Path) -> Result<(), String> {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    // `--env` is in the `open` of macOS 15 (checked there). An `open` without it fails here: the caller then
    // does not exit.
    let out = std::process::Command::new("/usr/bin/open")
        .args(open_args(bundle, &args))
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("/usr/bin/open: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("/usr/bin/open: {} {}", out.status, String::from_utf8_lossy(&out.stderr).trim()))
    }
}

fn current_bundle() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    std::env::current_exe().ok().as_deref().and_then(bundle_of)
}

#[cfg(target_os = "macos")]
mod sys {
    use std::ffi::{c_char, c_int, c_void};

    extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn kill(pid: c_int, sig: c_int) -> c_int;
        fn getppid() -> c_int;
    }

    /// `RTLD_DEFAULT` of macOS.
    const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;
    const ESRCH: i32 = 3;

    /// The responsible process of `pid`: `responsibility_get_pid_responsible_for_pid` of libSystem. The function
    /// is not in the SDK headers, so it is looked up at run time: None when it is not there or fails.
    pub fn responsible_pid(pid: i32) -> Option<i32> {
        // SAFETY: a lookup of a C symbol by its NUL-terminated name in the images already loaded.
        let f = unsafe { dlsym(RTLD_DEFAULT, c"responsibility_get_pid_responsible_for_pid".as_ptr()) };
        if f.is_null() {
            return None;
        }
        // SAFETY: the symbol is `pid_t (*)(pid_t)`.
        let f: extern "C" fn(c_int) -> c_int = unsafe { std::mem::transmute(f) };
        let r = f(pid);
        (r > 0).then_some(r)
    }

    /// Whether a process with this pid exists (signal 0: nothing is sent). No permission still means it exists.
    pub fn alive(pid: i32) -> bool {
        // SAFETY: kill(2) with signal 0 only checks.
        if unsafe { kill(pid, 0) } == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() != Some(ESRCH)
    }

    pub fn parent_pid() -> i32 {
        // SAFETY: getppid has no preconditions.
        unsafe { getppid() }
    }
}

#[cfg(target_os = "macos")]
fn current(relaunched: bool) -> Launch {
    let pid = std::process::id() as i32;
    let responsible = sys::responsible_pid(pid);
    Launch {
        in_bundle: current_bundle().is_some(),
        relaunched,
        pid,
        parent: sys::parent_pid(),
        responsible,
        responsible_alive: responsible.map(sys::alive).unwrap_or(false),
    }
}

/// Set when this instance runs under a responsible process that is gone and could not get out of it.
static LAN_BLOCKED: AtomicBool = AtomicBool::new(false);
/// What `check_at_start` found, for the log (the log plugin is not up yet when it runs).
static NOTE: OnceLock<String> = OnceLock::new();

/// Whether the LAN connections of this app's children are expected to be dropped (shown in the header).
pub fn lan_blocked() -> bool {
    LAN_BLOCKED.load(Ordering::Relaxed)
}

/// The line for the log, once the log is up (None: a normal start).
pub fn note() -> Option<&'static str> {
    NOTE.get().map(String::as_str)
}

/// Reads the mark of a relaunched instance and removes it from the environment: it is about this process only,
/// not for the children (center, sessions).
fn take_mark() -> bool {
    let marked = std::env::var_os(RELAUNCHED_ENV).is_some();
    std::env::remove_var(RELAUNCHED_ENV);
    marked
}

/// What the start check ends with.
#[derive(Debug, PartialEq, Eq)]
pub struct Checked {
    /// The new instance was asked for: this process exits now.
    pub exit: bool,
    /// The LAN connections of the children are expected to be dropped (the header says so).
    pub blocked: bool,
    /// A line for the log (None: a plain start, nothing to say).
    pub note: Option<String>,
}

/// The start check without the OS: `open` asks LaunchServices for a new instance of the bundle.
pub fn check(launch: &Launch, bundle: Option<&Path>, open: impl FnOnce(&Path) -> Result<(), String>) -> Checked {
    let seen = format!(
        "pid={} parent={} responsible={:?} alive={}",
        launch.pid, launch.parent, launch.responsible, launch.responsible_alive
    );
    match (decide(launch), bundle) {
        (Decision::Relaunch, Some(bundle)) => match open(bundle) {
            Ok(()) => Checked { exit: true, blocked: false, note: None },
            Err(e) => Checked {
                exit: false,
                blocked: true,
                note: Some(format!("launch: 責任元の process が居ない（{seen}）。起動し直せない: {e}")),
            },
        },
        (Decision::Blocked, _) => Checked {
            exit: false,
            blocked: true,
            note: Some(format!("launch: 起動し直した後も責任元の process が居ない（{seen}）。LAN 宛ての通信が遮断されうる")),
        },
        // Went on. Said in the log whenever there is something to see: a relaunched instance, or one whose
        // responsible process is another one (a terminal, a dev build).
        _ => {
            let other = launch.responsible.is_some_and(|r| r != launch.pid);
            let note = if launch.relaunched {
                Some(format!("launch: LaunchServices 経由で起動し直された instance（{seen}）"))
            } else if other {
                Some(format!("launch: 責任元が自分でないが起動し直さない（bundle={} {seen}）", launch.in_bundle))
            } else {
                None
            };
            Checked { exit: false, blocked: false, note }
        }
    }
}

/// Call first in `run`, before the Tauri app (and its single-instance socket) exists: the instance started here
/// must not find this one still holding the socket.
#[cfg(target_os = "macos")]
pub fn check_at_start() {
    let launch = current(take_mark());
    let done = check(&launch, current_bundle().as_deref(), open_bundle);
    if done.exit {
        std::process::exit(0);
    }
    LAN_BLOCKED.store(done.blocked, Ordering::Relaxed);
    if let Some(note) = done.note {
        let _ = NOTE.set(note);
    }
}

#[cfg(not(target_os = "macos"))]
pub fn check_at_start() {}

/// Whether the header says that the LAN connections are dropped (asked once per window, workspace or not).
#[tauri::command]
pub fn launch_lan_blocked() -> bool {
    lan_blocked()
}

/// Set by `relaunch_app`: the exit that follows starts the app again (`relaunch_on_exit`).
static RELAUNCH_ON_EXIT: AtomicBool = AtomicBool::new(false);

/// Restart the app (after an update). In a bundle on macOS: exit, and start the new instance through
/// LaunchServices on the way out (`relaunch_on_exit`). Anywhere else (dev build, other OS): Tauri's own restart.
#[tauri::command]
pub fn relaunch_app(app: tauri::AppHandle) {
    if current_bundle().is_some() {
        RELAUNCH_ON_EXIT.store(true, Ordering::SeqCst);
        app.exit(0);
    } else {
        app.request_restart();
    }
}

/// The restart on the way out, without the OS. `open` asks LaunchServices for a new instance of the bundle;
/// when that fails, `spawn` starts the executable directly (the way Tauri restarts: better an app whose LAN
/// connections may be dropped than none). Returns the reason `open` failed, for the log.
pub fn relaunch_with(
    requested: bool,
    bundle: Option<&Path>,
    open: impl FnOnce(&Path) -> Result<(), String>,
    spawn: impl FnOnce(),
) -> Option<String> {
    if !requested {
        return None;
    }
    let err = open(bundle?).err()?;
    spawn();
    Some(err)
}

/// Call from `RunEvent::Exit`, after the center was stopped. Does nothing unless `relaunch_app` asked for it.
/// The single-instance plugin has removed its socket by now (its own `RunEvent::Exit` handler runs before the
/// app's), so the new instance does not find this one and step back. The socket is not removed here: while the
/// center was being stopped another instance may have started and made its own at the same path.
pub fn relaunch_on_exit() {
    let requested = RELAUNCH_ON_EXIT.swap(false, Ordering::SeqCst);
    let failed = relaunch_with(requested, current_bundle().as_deref(), open_bundle, || {
        if let Ok(exe) = std::env::current_exe() {
            if let Err(e) = std::process::Command::new(exe).args(std::env::args_os().skip(1)).spawn() {
                log::error!("launch: 起動し直せない: {e}");
            }
        }
    });
    if let Some(e) = failed {
        log::error!("launch: LaunchServices 経由で起動し直せない（{e}）。実行 file を直接起こした");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch() -> Launch {
        // Started by LaunchServices: responsible for itself, child of launchd.
        Launch { in_bundle: true, relaunched: false, pid: 500, parent: 1, responsible: Some(500), responsible_alive: true }
    }

    #[test]
    fn a_launch_from_finder_or_open_goes_on() {
        assert_eq!(decide(&launch()), Decision::Continue);
        // The instance a relaunch started: responsible for itself again.
        assert_eq!(decide(&Launch { relaunched: true, ..launch() }), Decision::Continue);
    }

    #[test]
    fn a_child_of_the_old_app_is_relaunched_once() {
        // Tauri's restart: the old app (pid 400) spawned this executable and is gone (parent is launchd now).
        let gone = Launch { responsible: Some(400), responsible_alive: false, ..launch() };
        assert_eq!(decide(&gone), Decision::Relaunch);
        // The old app has not finished exiting yet: it is still the parent.
        let leaving = Launch { parent: 400, responsible: Some(400), responsible_alive: true, ..launch() };
        assert_eq!(decide(&leaving), Decision::Relaunch);
        // The old app has exited but is not reaped yet (or its pid was taken by another process): it still
        // answers as alive, and the parent is launchd already.
        let unreaped = Launch { parent: 1, responsible: Some(400), responsible_alive: true, ..launch() };
        assert_eq!(decide(&unreaped), Decision::Relaunch);
        assert_eq!(decide(&Launch { relaunched: true, ..unreaped }), Decision::Blocked);
        // Already relaunched and still the same: no second relaunch (no loop), the user is told instead.
        assert_eq!(decide(&Launch { relaunched: true, ..gone }), Decision::Blocked);
        assert_eq!(decide(&Launch { relaunched: true, ..leaving }), Decision::Blocked);
    }

    #[test]
    fn a_direct_spawn_by_a_living_app_is_relaunched_once() {
        // Any app (600, alive and staying) that spawns the executable itself: responsible = parent.
        let l = Launch { parent: 600, responsible: Some(600), responsible_alive: true, ..launch() };
        assert_eq!(decide(&l), Decision::Relaunch);
        assert_eq!(decide(&Launch { relaunched: true, ..l }), Decision::Blocked);
    }

    fn gone() -> Launch {
        Launch { responsible: Some(400), responsible_alive: false, ..launch() }
    }

    #[test]
    fn the_check_exits_only_after_open_took_the_request() {
        let bundle = Path::new("/Applications/bantou.app");
        let mut asked = None;
        let done = check(&gone(), Some(bundle), |b| {
            asked = Some(b.to_path_buf());
            Ok(())
        });
        assert_eq!(done, Checked { exit: true, blocked: false, note: None });
        assert_eq!(asked.as_deref(), Some(bundle));
    }

    #[test]
    fn a_failed_open_goes_on_and_raises_the_flag() {
        // e.g. an `open` without `--env`: no exit (the app would be gone), the header tells the user.
        let done = check(&gone(), Some(Path::new("/Applications/bantou.app")), |_| Err("open: exit status: 1".into()));
        assert!(!done.exit);
        assert!(done.blocked);
        let note = done.note.unwrap();
        assert!(note.contains("open: exit status: 1"));
        assert!(note.contains("pid=500 parent=1 responsible=Some(400) alive=false"));
    }

    #[test]
    fn a_marked_instance_never_opens_again() {
        let marked = Launch { relaunched: true, ..gone() };
        let done = check(&marked, Some(Path::new("/Applications/bantou.app")), |_| panic!("second relaunch"));
        assert!(!done.exit);
        assert!(done.blocked);
        assert!(done.note.unwrap().contains("responsible=Some(400)"));
        // Marked and fine (the normal result of a relaunch): nothing opened, no flag, one line for the log.
        let fine = Launch { relaunched: true, ..launch() };
        let done = check(&fine, Some(Path::new("/Applications/bantou.app")), |_| panic!("second relaunch"));
        assert_eq!((done.exit, done.blocked), (false, false));
        assert!(done.note.unwrap().contains("起動し直された instance"));
    }

    #[test]
    fn a_start_that_goes_on_logs_what_it_saw_unless_it_is_plain() {
        let never = |_: &Path| -> Result<(), String> { panic!("no relaunch") };
        // Plain start: nothing.
        assert_eq!(check(&launch(), Some(Path::new("/A.app")), never), Checked { exit: false, blocked: false, note: None });
        // From a terminal: goes on, with the values in the log.
        let term = Launch { parent: 310, responsible: Some(300), responsible_alive: true, ..launch() };
        let done = check(&term, Some(Path::new("/A.app")), never);
        assert_eq!((done.exit, done.blocked), (false, false));
        assert!(done.note.unwrap().contains("pid=500 parent=310 responsible=Some(300) alive=true"));
        // A dev build under a dead responsible process: goes on.
        let dev = Launch { in_bundle: false, ..gone() };
        let done = check(&dev, None, never);
        assert_eq!((done.exit, done.blocked), (false, false));
        assert!(done.note.unwrap().contains("bundle=false"));
    }

    #[test]
    fn the_mark_is_read_once_and_removed_from_the_environment() {
        // The only test that touches this variable.
        std::env::set_var(RELAUNCHED_ENV, "1");
        assert!(take_mark());
        assert!(std::env::var_os(RELAUNCHED_ENV).is_none());
        assert!(!take_mark());
    }

    #[test]
    fn the_restart_on_exit_opens_the_bundle_and_falls_back_to_a_direct_spawn() {
        use std::cell::Cell;
        let bundle = Path::new("/Applications/bantou.app");
        let (opened, spawned) = (Cell::new(0), Cell::new(0));
        let ok = |_: &Path| {
            opened.set(opened.get() + 1);
            Ok(())
        };
        let spawn = || spawned.set(spawned.get() + 1);
        // Not asked for (a normal quit): nothing.
        assert_eq!(relaunch_with(false, Some(bundle), ok, spawn), None);
        assert_eq!((opened.get(), spawned.get()), (0, 0));
        // Asked for: `open`, no direct spawn.
        assert_eq!(relaunch_with(true, Some(bundle), ok, spawn), None);
        assert_eq!((opened.get(), spawned.get()), (1, 0));
        // `open` failed: the executable is started directly, and the reason comes back for the log.
        let failed = relaunch_with(true, Some(bundle), |_| Err("open: no".into()), spawn);
        assert_eq!(failed.as_deref(), Some("open: no"));
        assert_eq!(spawned.get(), 1);
        // No bundle (dev build: `relaunch_app` uses Tauri's restart there): nothing.
        assert_eq!(relaunch_with(true, None, ok, spawn), None);
        assert_eq!((opened.get(), spawned.get()), (1, 1));
    }

    #[test]
    fn a_launch_from_a_terminal_goes_on() {
        // `bantou <dir>` typed in a terminal: the terminal app (300) is responsible and alive, the parent is a shell (310).
        let l = Launch { parent: 310, responsible: Some(300), responsible_alive: true, ..launch() };
        assert_eq!(decide(&l), Decision::Continue);
        assert_eq!(decide(&Launch { relaunched: true, ..l }), Decision::Continue);
    }

    #[test]
    fn a_dev_build_or_an_unknown_responsible_process_goes_on() {
        let gone = Launch { responsible: Some(400), responsible_alive: false, ..launch() };
        assert_eq!(decide(&Launch { in_bundle: false, ..gone.clone() }), Decision::Continue);
        assert_eq!(decide(&Launch { responsible: None, responsible_alive: false, ..launch() }), Decision::Continue);
        assert_eq!(decide(&Launch { responsible: Some(-1), responsible_alive: false, ..launch() }), Decision::Continue);
    }

    #[test]
    fn the_bundle_is_found_from_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Applications/bantou.app/Contents/MacOS/bantou")),
            Some(PathBuf::from("/Applications/bantou.app"))
        );
        // dev build / test binary
        assert_eq!(bundle_of(Path::new("/w/packages/desktop/src-tauri/target/debug/bantou")), None);
        assert_eq!(bundle_of(Path::new("/x/Contents/MacOS/bantou")), None);
        assert_eq!(bundle_of(Path::new("/Applications/bantou.app/Contents/Resources/bantou")), None);
    }

    #[test]
    fn open_starts_a_new_marked_instance_with_the_same_arguments() {
        let bundle = Path::new("/Applications/bantou.app");
        let plain: Vec<String> = open_args(bundle, &[]).iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(plain, ["-n", "/Applications/bantou.app", "--env", "BANTOU_RELAUNCHED=1"]);
        let with: Vec<String> =
            open_args(bundle, &["/Users/u/ws".into()]).iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(with, ["-n", "/Applications/bantou.app", "--env", "BANTOU_RELAUNCHED=1", "--args", "/Users/u/ws"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_os_tells_the_responsible_process_of_this_test() {
        // The test binary is not in a bundle, so nothing is decided from it: only that the lookup works here.
        let l = current(false);
        assert!(!l.in_bundle);
        assert!(l.responsible.is_some(), "responsibility_get_pid_responsible_for_pid is not available");
        assert!(sys::alive(l.pid));
        assert_eq!(decide(&l), Decision::Continue);
    }
}
