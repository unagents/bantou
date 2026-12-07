//! One run of the updater (`scripts/update-center.sh`): its copy outside the app, its start, and the file it reports in.
//!
//! The updater replaces this app, and stops it in the middle (docs/design/center-update-button.md 3.2). So it runs from
//! a copy in `~/.local/share/bantou/center-update/`, in a session of its own (`setsid`): `launchctl bootout` of the
//! app's job kills the children of the job, but not a process that left its session (measured, design.md of the change).
//! It writes `status.json` in the same directory; the app that comes up afterwards reads the result there.

use crate::center::drop_claude_parent_markers;
use crate::clock;
use crate::update_release::{Dmg, Version};
use serde_json::Value;
use std::fs::{self, DirBuilder, OpenOptions, Permissions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

/// The directory of the update, in the state dir.
pub const DIR_NAME: &str = "center-update";
/// The updater: the resource of the bundle (`bundle.resources` in tauri.conf.json) and its copy have the same name.
pub const SCRIPT_NAME: &str = "update-center.sh";
pub const STATUS_NAME: &str = "status.json";

/// Makes the directory, for the owner only (also when it was there with other permissions).
pub fn ensure_dir(dir: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    fs::set_permissions(dir, Permissions::from_mode(0o700))
}

/// Copies the updater out of the app. A new file put in place by a rename: a shell reads its script while it runs, so
/// the file of an earlier run is never written over.
pub fn copy_script(source: &Path, dir: &Path) -> io::Result<PathBuf> {
    let text = fs::read(source)?;
    ensure_dir(dir)?;
    let to = dir.join(SCRIPT_NAME);
    let tmp = dir.join(format!("{SCRIPT_NAME}.{}.tmp", std::process::id()));
    let _ = fs::remove_file(&tmp);
    let mut f = OpenOptions::new().write(true).create_new(true).mode(0o700).open(&tmp)?;
    f.write_all(&text)?;
    drop(f);
    fs::rename(&tmp, &to)?;
    Ok(to)
}

/// `--version X.Y.Z --url <dmg> --sha256 <hex> [--working a,b]`. The names are only for the record of the run.
pub fn script_args(version: Version, dmg: &Dmg, working: &[String]) -> Vec<String> {
    let mut args = vec!["--version".to_string(), version.to_string(), "--url".into(), dmg.url.clone(), "--sha256".into(), dmg.sha256.clone()];
    if !working.is_empty() {
        // A session name has neither (`SESSION_NAME` of the center); the list stays a list whatever comes in.
        let names: Vec<String> = working.iter().map(|n| n.replace(|c: char| c == ',' || c.is_control(), "_")).collect();
        args.push("--working".into());
        args.push(names.join(","));
    }
    args
}

/// Starts the copy in a session of its own, with no input and output.
pub fn launch(script: &Path, args: &[String]) -> io::Result<Child> {
    command(script, args).spawn()
}

fn command(script: &Path, args: &[String]) -> Command {
    let mut cmd = Command::new(script);
    drop_claude_parent_markers(&mut cmd)
        // The updater opens the new app with `open`, and an opened app inherits the environment (open(1)). With launchd's
        // mark of this job in it, that instance would take itself for launchd's (`login_item::is_launchd_job`): it would
        // run the center itself and never register the new app.
        .env_remove("XPC_SERVICE_NAME")
        .args(args)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: setsid(2) is async-signal-safe and touches no memory of the parent.
    unsafe {
        cmd.pre_exec(|| if libc::setsid() == -1 { Err(io::Error::last_os_error()) } else { Ok(()) });
    }
    cmd
}

/// Whether a process of this user has the pid.
pub fn pid_alive(pid: i64) -> bool {
    // SAFETY: signal 0 only looks.
    libc::pid_t::try_from(pid).is_ok_and(|p| p > 0 && unsafe { libc::kill(p, 0) } == 0)
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Phase {
    /// The updater is at work.
    Running,
    Succeeded,
    /// Ended before the center was replaced.
    Failed,
    /// The new version did not come up; the one before is back.
    RolledBack,
    /// The new version did not come up, and neither did the one before.
    RollbackFailed,
    /// In the middle of the work, but the updater is gone.
    Stalled,
}

/// What `status.json` says.
#[derive(Debug, PartialEq, Clone)]
pub struct Run {
    pub phase: Phase,
    /// The `state` as written.
    pub state: String,
    pub to: String,
    pub message: String,
    pub updated_at: Option<i64>,
    /// The updater is still there. Also after the end: it can add a message to a success.
    pub alive: bool,
    /// The whole file, for the center.
    pub raw: Value,
}

/// Reads the text of `status.json`. `None`: not a status (no file, a broken one).
pub fn parse_run(text: &str, alive: impl Fn(i64) -> bool) -> Option<Run> {
    let raw: Value = serde_json::from_str(text).ok()?;
    let word = |key: &str| raw.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let state = raw.get("state")?.as_str()?.to_string();
    let alive = raw.get("pid").and_then(Value::as_i64).is_some_and(alive);
    let phase = match state.as_str() {
        "succeeded" => Phase::Succeeded,
        "failed" => Phase::Failed,
        "rolled_back" => Phase::RolledBack,
        "rollback_failed" => Phase::RollbackFailed,
        _ if alive => Phase::Running,
        _ => Phase::Stalled,
    };
    Some(Run { phase, to: word("to"), message: word("message"), updated_at: clock::parse_iso8601(&word("updatedAt")), alive, state, raw })
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::update_release::tests::SHA;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    /// A new directory of a test. In the temp dir, not in `target`: the path of a Unix socket has 103 bytes at most.
    pub struct TestDir(pub PathBuf);

    impl TestDir {
        pub fn new() -> TestDir {
            static N: AtomicU32 = AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!("bcu-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            TestDir(dir)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    pub fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    pub fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < end, "timed out: {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn dmg() -> Dmg {
        Dmg { url: "https://example.com/x.dmg".into(), sha256: SHA.into() }
    }

    #[test]
    fn the_script_is_copied_for_the_owner_only() {
        let t = TestDir::new();
        let source = t.0.join("bundled.sh");
        fs::write(&source, "#!/bin/bash\n# 1\n").unwrap();
        fs::set_permissions(&source, Permissions::from_mode(0o644)).unwrap();
        let dir = t.0.join("state").join(DIR_NAME);
        let copy = copy_script(&source, &dir).unwrap();
        assert_eq!(copy, dir.join(SCRIPT_NAME));
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&copy), 0o700);
        // Again, with the first copy open (as a running shell has it): the open file keeps its text, the path has the new one.
        use std::io::Read;
        let mut running = fs::File::open(&copy).unwrap();
        fs::set_permissions(&dir, Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(&copy, Permissions::from_mode(0o644)).unwrap();
        fs::write(&source, "#!/bin/bash\n# 2\n").unwrap();
        copy_script(&source, &dir).unwrap();
        let mut old = String::new();
        running.read_to_string(&mut old).unwrap();
        assert_eq!(old, "#!/bin/bash\n# 1\n");
        assert_eq!(fs::read_to_string(&copy).unwrap(), "#!/bin/bash\n# 2\n");
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&copy), 0o700);
        // nothing else is left there
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert!(copy_script(&t.0.join("missing.sh"), &dir).is_err());
    }

    #[test]
    fn the_arguments_are_the_agreed_ones() {
        let v = Version::parse("0.1.81").unwrap();
        assert_eq!(script_args(v, &dmg(), &[]), ["--version", "0.1.81", "--url", "https://example.com/x.dmg", "--sha256", SHA]);
        let args = script_args(v, &dmg(), &["a".into(), "b-1".into()]);
        assert_eq!(args[6..], ["--working", "a,b-1"]);
        // a name never becomes two
        assert_eq!(script_args(v, &dmg(), &["a,b\nc".into()])[7], "a_b_c");
    }

    #[test]
    fn the_script_runs_in_its_own_session_without_our_marks() {
        let t = TestDir::new();
        let source = t.0.join("fake.sh");
        // Writes what it got, then waits for `go` so that the test can look at the process.
        fs::write(
            &source,
            "#!/bin/bash\ncd \"$(dirname \"$0\")\" || exit 9\n{ printf '%s\\n' \"$@\"; echo \"home=${HOME:+yes}\"; \
             if read -r _; then echo stdin=open; else echo stdin=closed; fi; } > out.tmp\nmv out.tmp out\nfor _ in $(seq 400); do [ -e go ] && exit 7; sleep 0.05; done\n",
        )
        .unwrap();
        let dir = t.0.join("d");
        let copy = copy_script(&source, &dir).unwrap();
        let args = ["--version".to_string(), "a b".to_string()];
        let cmd = command(&copy, &args);
        for name in ["XPC_SERVICE_NAME", "CLAUDECODE"] {
            assert!(cmd.get_envs().any(|(k, v)| k == name && v.is_none()), "{name} is not removed");
        }
        let mut child = launch(&copy, &args).unwrap();
        let pid = child.id() as libc::pid_t;
        wait_for("the output of the script", || dir.join("out").exists());
        // SAFETY: getsid(2) only looks.
        assert_eq!(unsafe { libc::getsid(pid) }, pid, "the leader of a session of its own");
        assert_ne!(unsafe { libc::getsid(0) }, pid);
        assert!(pid_alive(i64::from(pid)));
        assert_eq!(fs::read_to_string(dir.join("out")).unwrap(), "--version\na b\nhome=yes\nstdin=closed\n");
        fs::write(dir.join("go"), "").unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(7));
        assert!(!pid_alive(i64::from(pid)));
    }

    #[test]
    fn a_pid_that_is_no_process_of_ours_is_not_alive() {
        assert!(pid_alive(i64::from(std::process::id())));
        // 0 and the negative ones are groups for kill(2), 1 is root's
        for pid in [0, -1, 1, i64::MAX] {
            assert!(!pid_alive(pid), "{pid}");
        }
    }

    #[test]
    fn the_phase_follows_the_state_and_the_pid() {
        let phase = |state: &str, alive: bool| {
            let text = format!(r#"{{"schema":1,"state":"{state}","from":"0.1.80","to":"0.1.81","updatedAt":"2026-12-08T03:04:05Z","pid":42,"message":"m","workingSessions":[]}}"#);
            parse_run(&text, |pid| pid == 42 && alive).unwrap().phase
        };
        for state in ["downloading", "checking", "staging", "stopping", "replacing", "starting", "verifying", "rolling_back"] {
            assert_eq!(phase(state, true), Phase::Running, "{state}");
            assert_eq!(phase(state, false), Phase::Stalled, "{state}");
        }
        for (state, want) in
            [("succeeded", Phase::Succeeded), ("failed", Phase::Failed), ("rolled_back", Phase::RolledBack), ("rollback_failed", Phase::RollbackFailed)]
        {
            // the end stays the end, whoever has the pid now
            assert_eq!(phase(state, true), want);
            assert_eq!(phase(state, false), want);
        }
        let run = parse_run(r#"{"state":"failed","to":"0.1.81","updatedAt":"2026-12-08T03:04:05Z","message":"m","extra":1}"#, |_| false).unwrap();
        assert_eq!((run.to.as_str(), run.message.as_str(), run.updated_at), ("0.1.81", "m", Some(1_796_699_045)));
        assert_eq!(run.raw["extra"], 1);
        // no pid: nobody is at work
        assert_eq!(parse_run(r#"{"state":"staging"}"#, |_| true).unwrap().phase, Phase::Stalled);
        for broken in ["", "{", "[]", "{}", r#"{"state":1}"#] {
            assert_eq!(parse_run(broken, |_| true), None, "{broken}");
        }
    }
}
