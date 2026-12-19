//! System LaunchDaemon management mode.
//!
//! When `/Library/Application Support/Bantou/service.json` exists, this app is only a manager.
//! It does not register the old LaunchAgent, does not spawn the center, and does not stop the
//! center when the GUI exits. A present but invalid manifest is still management-only.

use crate::update_release::{self, Version};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

pub const MANIFEST_PATH: &str = "/Library/Application Support/Bantou/service.json";
pub const CONTROL_PATH: &str = "/Library/PrivilegedHelperTools/jp.grrow.bantou-center-control";
pub const DAEMON_TARGET: &str = "system/jp.grrow.bantou.center";
pub const SCHEMA: &str = "bantou.center.service/1";
pub const CONFIG_FILE: &str = "center-server.json";
pub const PKG_PREFIX: &str = "https://github.com/unagents/bantou/releases/download/";
pub const BREW_UPGRADE: &str = "brew upgrade --cask unagents/tap/bantou";
const ALLOWED_KEYS: [&str; 6] = ["schema", "user", "uid", "home", "stateDir", "configPath"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manifest { pub user: String, pub uid: u32, pub home: PathBuf, pub state_dir: PathBuf, pub config_path: PathBuf }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMeta { pub uid: u32, pub mode: u32, pub is_symlink: bool, pub is_dir: bool, pub is_file: bool }
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mode { Legacy, System(SystemMode) }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemMode { pub manifest: Result<Manifest, String> }
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action { Status, Start, Stop, Restart }
impl Action {
    pub fn arg(self) -> &'static str { match self { Action::Status => "status", Action::Start => "start", Action::Stop => "stop", Action::Restart => "restart" } }
    pub fn needs_admin(self) -> bool { !matches!(self, Action::Status) }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel { Finder, Brew }
static MODE: OnceLock<Mode> = OnceLock::new();
pub fn installed_mode() -> &'static Mode { MODE.get_or_init(detect_installed) }
pub fn managing() -> bool { matches!(installed_mode(), Mode::System(_)) }
pub fn install_mode_for_test(mode: Mode) { let _ = MODE.set(mode); }
fn detect_installed() -> Mode {
    let path = Path::new(MANIFEST_PATH);
    let meta = fs::symlink_metadata(path).ok().map(meta_of);
    let body = match &meta { Some(m) if m.is_file && !m.is_symlink => fs::read_to_string(path).ok(), _ => None };
    let uid = current_uid();
    let user = user_name(uid);
    classify(path, meta.as_ref(), body.as_deref(), uid, user.as_deref())
}
fn meta_of(m: fs::Metadata) -> FileMeta {
    use std::os::unix::fs::MetadataExt;
    let kind = m.file_type();
    FileMeta { uid: m.uid(), mode: m.mode() & 0o777, is_symlink: kind.is_symlink(), is_dir: kind.is_dir(), is_file: kind.is_file() }
}
fn current_uid() -> u32 { unsafe { libc::getuid() } }
fn user_name(uid: u32) -> Option<String> {
    let mut buf = vec![0u8; 16 * 1024];
    let mut pwd = unsafe { std::mem::zeroed() };
    let mut result = std::ptr::null_mut();
    let rc = unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr().cast(), buf.len(), &mut result) };
    if rc != 0 || result.is_null() { return None; }
    let name = unsafe { std::ffi::CStr::from_ptr((*result).pw_name) };
    name.to_str().ok().map(str::to_string)
}
pub fn classify(path: &Path, meta: Option<&FileMeta>, body: Option<&str>, current_uid: u32, current_user: Option<&str>) -> Mode {
    let Some(meta) = meta else { return Mode::Legacy; };
    Mode::System(SystemMode { manifest: validate_manifest(path, meta, body, current_uid, current_user) })
}
pub fn validate_manifest(path: &Path, meta: &FileMeta, body: Option<&str>, current_uid: u32, current_user: Option<&str>) -> Result<Manifest, String> {
    if meta.is_symlink { return Err(format!("service manifest が symlink なので管理できない: {}", path.display())); }
    if !meta.is_file { return Err(format!("service manifest が通常 file でないので管理できない: {}", path.display())); }
    if meta.uid != 0 { return Err(format!("service manifest の所有者が root でない（uid {}）ので管理できない", meta.uid)); }
    if meta.mode & 0o022 != 0 { return Err(format!("service manifest が group/other から書ける（mode {:o}）ので管理できない", meta.mode)); }
    let body = body.ok_or_else(|| format!("service manifest を読めない: {}", path.display()))?;
    let manifest = parse_manifest(body)?;
    if manifest.uid != current_uid { return Err(format!("service は別ユーザー（uid {}）のもの。管理者認証なしではその設定を扱えない", manifest.uid)); }
    if let Some(name) = current_user { if name != manifest.user { return Err(format!("service の user（{}）が今のユーザー（{name}）と違うので設定を扱えない", manifest.user)); } }
    Ok(manifest)
}
pub fn parse_manifest(body: &str) -> Result<Manifest, String> {
    let value: Value = serde_json::from_str(body).map_err(|_| "service manifest が JSON でない".to_string())?;
    let obj = value.as_object().ok_or("service manifest が JSON object でない")?;
    if obj.len() != ALLOWED_KEYS.len() || ALLOWED_KEYS.iter().any(|k| !obj.contains_key(*k)) { return Err(format!("service manifest の key は {} だけ", ALLOWED_KEYS.join(", "))); }
    let schema = str_field(obj, "schema")?;
    if schema != SCHEMA { return Err(format!("service manifest の schema が {SCHEMA} でない（{schema}）")); }
    let user = str_field(obj, "user")?;
    if !valid_user(&user) { return Err("service manifest の user が使えない".to_string()); }
    let uid = obj.get("uid").and_then(Value::as_u64).filter(|n| *n <= u32::MAX as u64).ok_or("service manifest の uid が整数でない")? as u32;
    let home = abs_field(obj, "home")?;
    let state_dir = abs_field(obj, "stateDir")?;
    let config_path = abs_field(obj, "configPath")?;
    if !state_dir.starts_with(&home) { return Err("service manifest の stateDir が home の下に無い".to_string()); }
    if config_path.parent() != Some(state_dir.as_path()) || config_path.file_name().and_then(|n| n.to_str()) != Some(CONFIG_FILE) { return Err(format!("service manifest の configPath は stateDir/{CONFIG_FILE} でなければならない")); }
    Ok(Manifest { user, uid, home, state_dir, config_path })
}
fn str_field(obj: &Map<String, Value>, key: &str) -> Result<String, String> {
    obj.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string).ok_or_else(|| format!("service manifest の {key} が文字列でない"))
}
fn abs_field(obj: &Map<String, Value>, key: &str) -> Result<PathBuf, String> {
    let text = str_field(obj, key)?;
    let path = PathBuf::from(&text);
    if !path.is_absolute() || !safe_components(&path) { return Err(format!("service manifest の {key} が安全な絶対 path でない")); }
    Ok(path)
}
fn valid_user(user: &str) -> bool { !user.is_empty() && user.len() <= 32 && user.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-') && !user.starts_with('-') }
fn safe_components(path: &Path) -> bool { path.components().all(|c| matches!(c, Component::RootDir | Component::Normal(_))) }
pub fn settings_config(mode: &Mode, current_uid: u32) -> Result<Option<PathBuf>, String> {
    match mode {
        Mode::Legacy => Ok(None),
        Mode::System(s) => {
            let manifest = s.manifest.as_ref().map_err(Clone::clone)?;
            if manifest.uid != current_uid { return Err(format!("別ユーザー（uid {}）の設定は管理者認証なしでは扱えない", manifest.uid)); }
            Ok(Some(manifest.config_path.clone()))
        }
    }
}
pub fn reject_linked_config(meta: &FileMeta, path: &Path) -> Result<(), String> {
    if meta.is_symlink { return Err(format!("設定 file が symlink なので開かない: {}", path.display())); }
    if meta.is_file && meta.mode & 0o022 != 0 { return Err(format!("設定 file が group/other から書けるので開かない: {}", path.display())); }
    Ok(())
}
pub fn control_argv(action: Action) -> [&'static str; 2] { [CONTROL_PATH, action.arg()] }
pub fn admin_script(action: Action) -> Result<&'static str, String> {
    match action {
        Action::Start => Ok("do shell script \"/Library/PrivilegedHelperTools/jp.grrow.bantou-center-control start\" with administrator privileges"),
        Action::Stop => Ok("do shell script \"/Library/PrivilegedHelperTools/jp.grrow.bantou-center-control stop\" with administrator privileges"),
        Action::Restart => Ok("do shell script \"/Library/PrivilegedHelperTools/jp.grrow.bantou-center-control restart\" with administrator privileges"),
        Action::Status => Err("status は管理者認証を使わない".to_string()),
    }
}
pub fn pkg_name(version: &Version) -> String { format!("bantou_{version}_aarch64.pkg") }
pub fn pkg_url(version: &Version) -> String { format!("{PKG_PREFIX}v{version}/{}", pkg_name(version)) }
pub fn channel_of(exe: &Path) -> Channel { if exe.to_string_lossy().contains("/Caskroom/bantou/") { Channel::Brew } else { Channel::Finder } }
pub fn install_note(channel: Channel, version: Option<&Version>) -> String {
    match channel {
        Channel::Brew => format!("Homebrew で入っている。GUI は brew を実行しない。ターミナルで `{BREW_UPGRADE}` を実行する。"),
        Channel::Finder => match version { Some(v) => format!("署名済みの同一リリース pkg を Installer で開く: {}", pkg_url(v)), None => "署名済みの同一リリース pkg を Installer で開く。".to_string() },
    }
}
pub fn checked_pkg_url(version: &Version, url: &str) -> Result<String, String> {
    let expected = pkg_url(version);
    if url != expected || !url.starts_with(PKG_PREFIX) { return Err(format!("pkg の URL が想定と違うので開かない: {url}")); }
    Ok(expected)
}
pub fn launchctl_status_argv() -> [&'static str; 3] { ["/bin/launchctl", "print", DAEMON_TARGET] }
pub fn running_from_launchctl(output: &str) -> Option<bool> {
    let state = output.lines().map(str::trim).find_map(|l| l.strip_prefix("state = "))?.trim();
    Some(state == "running")
}
pub fn status_line(launchctl_ok: bool, output: Option<&str>) -> String {
    if !launchctl_ok { return "LaunchDaemon の状態を launchctl から取れない。center の HTTP には頼らない。".to_string(); }
    match output.and_then(running_from_launchctl) {
        Some(true) => "LaunchDaemon は running。".to_string(),
        Some(false) => "LaunchDaemon は止まっている。起動できる。".to_string(),
        None => "launchctl の答えに state が無い。center の HTTP には頼らない。".to_string(),
    }
}
pub fn run_admin(action: Action, osascript: impl Fn(&'static str) -> Result<String, String>) -> Result<String, String> {
    let script = admin_script(action)?;
    if !script.contains(CONTROL_PATH) || !script.contains(action.arg()) || script.contains(" && ") { return Err("管理者認証のコマンドが固定契約と違う".to_string()); }
    osascript(script)
}
#[cfg(target_os = "macos")]
pub fn perform(action: Action) -> Result<String, String> {
    if !managing() { return Err("system service の manifest が無い".to_string()); }
    match action { Action::Status => unprivileged_status(), _ => run_admin(action, osascript_admin) }
}
#[cfg(target_os = "macos")]
fn unprivileged_status() -> Result<String, String> {
    use std::process::{Command, Stdio};
    match Command::new("/bin/launchctl").args(["print", DAEMON_TARGET]).stderr(Stdio::piped()).output() {
        Ok(out) => Ok(status_line(out.status.success(), Some(&String::from_utf8_lossy(&out.stdout)))),
        Err(e) => Err(format!("launchctl を実行できない: {e}")),
    }
}
#[cfg(target_os = "macos")]
fn osascript_admin(script: &'static str) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let out = Command::new("/usr/bin/osascript").args(["-e", script]).stdin(Stdio::null()).output().map_err(|e| format!("管理者認証を開始できない: {e}"))?;
    if out.status.success() { Ok(String::from_utf8_lossy(&out.stdout).trim().to_string()) } else { Err(format!("管理者認証が終わらなかった: {}", String::from_utf8_lossy(&out.stderr).trim())) }
}
#[cfg(target_os = "macos")]
pub fn open_pkg(url: &str) -> Result<(), String> {
    use std::process::{Command, Stdio};
    let url = checked_pkg_url(&version_from_pkg_url(url)?, url)?;
    let out = Command::new("/usr/bin/open").arg(&url).stdin(Stdio::null()).output().map_err(|e| format!("pkg を開けない: {e}"))?;
    if out.status.success() { Ok(()) } else { Err(format!("pkg を開けない: {}", String::from_utf8_lossy(&out.stderr).trim())) }
}
fn version_from_pkg_url(url: &str) -> Result<Version, String> {
    let rest = url.strip_prefix(PKG_PREFIX).ok_or_else(|| format!("pkg の URL が想定と違うので開かない: {url}"))?;
    let (tag, name) = rest.split_once('/').ok_or_else(|| format!("pkg の URL が想定と違うので開かない: {url}"))?;
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok_or_else(|| format!("pkg の URL の版を読めない: {url}"))?;
    if name != pkg_name(&version) { return Err(format!("pkg の名前が想定と違うので開かない: {name}")); }
    Ok(version)
}
pub fn finder_pkg_from_release(body: &str) -> Result<(Version, String), String> {
    let latest = update_release::parse_latest(body)?;
    let name = pkg_name(&latest.version);
    let release: Value = serde_json::from_str(body).map_err(|_| "GitHub の答えを読めない（JSON でない）".to_string())?;
    let asset = release.get("assets").and_then(Value::as_array).and_then(|a| a.iter().find(|x| x.get("name").and_then(Value::as_str) == Some(name.as_str()))).ok_or_else(|| format!("{} が出ているが、pkg（{name}）が無いので Installer を開けない", latest.version))?;
    let url = asset.get("browser_download_url").and_then(Value::as_str).unwrap_or("");
    checked_pkg_url(&latest.version, url)?;
    Ok((latest.version, url.to_string()))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn root_file() -> FileMeta { FileMeta { uid: 0, mode: 0o644, is_symlink: false, is_dir: false, is_file: true } }
    fn manifest_json() -> String { r#"{"schema":"bantou.center.service/1","user":"ada","uid":501,"home":"/Users/ada","stateDir":"/Users/ada/.local/share/bantou","configPath":"/Users/ada/.local/share/bantou/center-server.json"}"#.to_string() }
    #[test]
    fn missing_manifest_is_legacy_and_present_never_falls_back() {
        let path = Path::new(MANIFEST_PATH);
        assert_eq!(classify(path, None, None, 501, Some("ada")), Mode::Legacy);
        assert!(matches!(classify(path, Some(&root_file()), Some("{"), 501, Some("ada")), Mode::System(SystemMode { manifest: Err(_) })));
        let link = FileMeta { is_symlink: true, is_file: false, ..root_file() };
        assert!(matches!(classify(path, Some(&link), Some("{}"), 501, Some("ada")), Mode::System(_)));
    }
    #[test]
    fn manifest_must_be_root_owned_unlinked_and_this_user() {
        let body = manifest_json();
        let path = Path::new(MANIFEST_PATH);
        assert!(validate_manifest(path, &root_file(), Some(&body), 501, Some("ada")).is_ok());
        assert!(validate_manifest(path, &FileMeta { uid: 501, ..root_file() }, Some(&body), 501, Some("ada")).unwrap_err().contains("root"));
        assert!(validate_manifest(path, &FileMeta { mode: 0o666, ..root_file() }, Some(&body), 501, Some("ada")).unwrap_err().contains("書ける"));
        assert!(validate_manifest(path, &root_file(), Some(&body), 502, Some("ada")).unwrap_err().contains("別ユーザー"));
        assert!(validate_manifest(path, &root_file(), Some(&body), 501, Some("bea")).unwrap_err().contains("user"));
        assert!(parse_manifest(&body.replace("center-server.json", "other.json")).is_err());
        assert!(parse_manifest(&body.replace("/Users/ada/.local/share/bantou", "/tmp/bantou")).unwrap_err().contains("home"));
        assert!(parse_manifest(&body.replace("bantou.center.service/1", "other")).is_err());
    }
    #[test]
    fn control_args_are_fixed_and_status_is_not_admin() {
        assert_eq!(control_argv(Action::Restart), [CONTROL_PATH, "restart"]);
        assert!(!Action::Status.needs_admin());
        assert!(admin_script(Action::Status).is_err());
        for action in [Action::Start, Action::Stop, Action::Restart] {
            assert_eq!(admin_script(action).unwrap(), format!("do shell script \"{} {}\" with administrator privileges", CONTROL_PATH, action.arg()));
        }
        let script = admin_script(Action::Stop).unwrap();
        assert!(script.contains(" stop") && !script.contains("restart") && !script.contains('$'));
        assert_eq!(run_admin(Action::Start, |_| Ok("ok".into())).unwrap(), "ok");
    }
    #[test]
    fn status_uses_launchctl_not_http() {
        assert_eq!(launchctl_status_argv(), ["/bin/launchctl", "print", DAEMON_TARGET]);
        assert_eq!(running_from_launchctl("state = running\nstate = not running"), Some(true));
        assert!(status_line(false, None).contains("HTTP には頼らない"));
        assert!(status_line(true, Some("state = not running")).contains("止まっている"));
    }
    #[test]
    fn pkg_url_matches_the_dmg_release_name() {
        let v = Version::parse("0.1.81").unwrap();
        assert_eq!(pkg_url(&v), "https://github.com/unagents/bantou/releases/download/v0.1.81/bantou_0.1.81_aarch64.pkg");
        assert!(checked_pkg_url(&v, "https://example.com/bantou_0.1.81_aarch64.pkg").is_err());
        assert_eq!(channel_of(Path::new("/opt/homebrew/Caskroom/bantou/0.1.80/bantou.app")), Channel::Brew);
        assert!(install_note(Channel::Brew, None).contains(BREW_UPGRADE));
    }
    #[test]
    fn other_user_settings_are_refused() {
        let mode = Mode::System(SystemMode { manifest: Ok(parse_manifest(&manifest_json()).unwrap()) });
        assert!(settings_config(&mode, 502).unwrap_err().contains("別ユーザー"));
        assert!(settings_config(&mode, 501).unwrap().unwrap().ends_with(CONFIG_FILE));
    }
}
