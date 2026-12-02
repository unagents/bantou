//! The settings screen's reading and writing of the center's config (`center-server.json`).
//!
//! Six items only: `workspace`, `remoteControl.claude`, `port`, `keyRanges`, `publicHost`, `token`. The file is read
//! as a JSON object and only the items the screen sends (the ones the user changed) are set or removed: the items it
//! does not send stay exactly as they are (also values the screen cannot show, e.g. a `port` written as a string),
//! as do unknown keys, the other items of `remoteControl` and the order of the keys. The checks of the sent items are
//! never looser than the center's own (`packages/center/src/config.ts`, `client-keys.ts` `parseRange`): a value the
//! center would not start with is not saved. `settings_cases.json` is the table of inputs the tests go through.

use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::Mutex;

/// The center's `MIN_TOKEN_LEN` (`packages/center/src/config.ts`): with a shorter token its http does not start.
pub const MIN_TOKEN_LEN: usize = 12;

/// What to do with the token: the screen never gets its value, so "unchanged" is a choice of its own.
#[derive(Debug, PartialEq, Eq, Clone, Default)]
pub enum TokenChange {
    #[default]
    Keep,
    Set(String),
    Remove,
}

/// What the screen sends: the text of the fields the user changed, as typed. `None`: not changed (the item in the
/// file is not touched); `Some("")` (or only blanks): the key is removed.
#[derive(Debug, PartialEq, Eq, Clone, Default)]
pub struct Input {
    pub workspace: Option<String>,
    pub claude: Option<String>,
    pub port: Option<String>,
    /// One range per line (commas separate too).
    pub key_ranges: Option<String>,
    pub public_host: Option<String>,
    pub token: TokenChange,
}

/// The checked values. Outer `None`: not changed (not touched). `Some(None)` / `Some(empty)`: the key is removed
/// (the center's default applies).
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Changes {
    pub workspace: Option<Option<String>>,
    pub claude: Option<Option<String>>,
    pub port: Option<Option<u16>>,
    pub key_ranges: Option<Vec<String>>,
    pub public_host: Option<Option<String>>,
    pub token: TokenChange,
}

/// Field name (as the screen knows it) to message.
pub type FieldErrors = BTreeMap<&'static str, String>;

#[derive(Debug, PartialEq, Eq)]
pub enum SaveError {
    /// The input did not pass: nothing was written.
    Fields(FieldErrors),
    /// The file could not be read or written (or is not a JSON object): it is left as it was.
    File(String),
}

impl Input {
    /// From the object the screen sends (`{workspace?, claude?, port?, keyRanges?, publicHost?, tokenAction, token?}`).
    /// A field that is missing (or `null`) is not changed.
    pub fn from_value(v: &Value) -> Result<Input, String> {
        let text = |k: &str| -> Result<Option<String>, String> {
            match v.get(k) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(s)) => Ok(Some(s.clone())),
                Some(_) => Err(format!("{k} が文字列でない")),
            }
        };
        let token = match v.get("tokenAction").and_then(|a| a.as_str()).unwrap_or("keep") {
            "keep" => TokenChange::Keep,
            "set" => TokenChange::Set(text("token")?.unwrap_or_default()),
            "remove" => TokenChange::Remove,
            other => return Err(format!("tokenAction が不正: {other}")),
        };
        Ok(Input {
            workspace: text("workspace")?,
            claude: text("claude")?,
            port: text("port")?,
            key_ranges: text("keyRanges")?,
            public_host: text("publicHost")?,
            token,
        })
    }
}

/// Whether one entry of the ranges is an IP or a CIDR, the way the center's `parseRange` takes it
/// (an IPv6 zone id, which node's `isIP` lets through, is not taken here).
pub fn is_range(entry: &str) -> bool {
    let mut parts = entry.split('/');
    let net = parts.next().unwrap_or("");
    let prefix = parts.next();
    if parts.next().is_some() {
        return false;
    }
    let max = if net.parse::<Ipv4Addr>().is_ok() {
        32
    } else if net.parse::<Ipv6Addr>().is_ok() {
        128
    } else {
        return false;
    };
    match prefix {
        None => true,
        Some(p) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
            let digits = p.trim_start_matches('0');
            digits.len() <= 3 && digits.parse::<u32>().unwrap_or(0) <= max
        }
    }
}

fn non_empty(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// Checks the fields that were sent (the others are not looked at). Every sent field is trimmed; an empty field
/// means "remove the key".
pub fn validate(input: &Input) -> Result<Changes, FieldErrors> {
    let mut errors = FieldErrors::new();

    let workspace = input.workspace.as_deref().map(non_empty);
    if workspace.as_ref().and_then(|w| w.as_deref()).is_some_and(|w| !w.starts_with('/')) {
        errors.insert("workspace", "絶対 path で入れる（/ で始まる）".to_string());
    }

    let port = input.port.as_deref().map(|p| match non_empty(p) {
        None => None,
        Some(p) => {
            let n = if p.bytes().all(|b| b.is_ascii_digit()) { p.parse::<u32>().ok() } else { None };
            match n.and_then(|n| u16::try_from(n).ok()).filter(|n| *n >= 1) {
                Some(n) => Some(n),
                None => {
                    errors.insert("port", "1〜65535 の整数で入れる".to_string());
                    None
                }
            }
        }
    });

    let key_ranges: Option<Vec<String>> = input
        .key_ranges
        .as_deref()
        .map(|k| k.split(|c| c == '\n' || c == ',').filter_map(non_empty).collect());
    if let Some(ranges) = &key_ranges {
        let bad: Vec<&str> = ranges.iter().map(|s| s.as_str()).filter(|s| !is_range(s)).collect();
        if !bad.is_empty() {
            errors.insert("keyRanges", format!("IP か CIDR で入れる（例: 192.168.1.0/24）: {}", bad.join("、")));
        }
    }

    let token = match &input.token {
        TokenChange::Set(t) => {
            let t = t.trim();
            if t.encode_utf16().count() < MIN_TOKEN_LEN {
                errors.insert("token", format!("{MIN_TOKEN_LEN} 文字以上で入れる"));
            }
            TokenChange::Set(t.to_string())
        }
        other => other.clone(),
    };

    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(Changes {
        workspace,
        claude: input.claude.as_deref().map(non_empty),
        port,
        key_ranges,
        public_host: input.public_host.as_deref().map(non_empty),
        token,
    })
}

fn set_or_remove(obj: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    match value {
        // `insert` on an existing key keeps its place (serde_json `preserve_order`).
        Some(v) => {
            obj.insert(key.to_string(), v);
        }
        // `shift_remove`: the order of the other keys stays.
        None => {
            obj.shift_remove(key);
        }
    }
}

/// Sets / removes the changed items in the config object. Everything else (the items not changed too) stays as it is.
pub fn apply(obj: &mut Map<String, Value>, c: &Changes) -> Result<(), String> {
    if let Some(workspace) = &c.workspace {
        set_or_remove(obj, "workspace", workspace.clone().map(Value::String));
    }
    if let Some(claude) = &c.claude {
        apply_claude(obj, claude)?;
    }
    if let Some(port) = c.port {
        set_or_remove(obj, "port", port.map(|p| json!(p)));
    }
    if let Some(ranges) = &c.key_ranges {
        set_or_remove(obj, "keyRanges", (!ranges.is_empty()).then(|| json!(ranges)));
    }
    if let Some(host) = &c.public_host {
        set_or_remove(obj, "publicHost", host.clone().map(Value::String));
    }
    match &c.token {
        TokenChange::Keep => {}
        TokenChange::Set(t) => set_or_remove(obj, "token", Some(Value::String(t.clone()))),
        TokenChange::Remove => set_or_remove(obj, "token", None),
    }
    Ok(())
}

/// Sets / removes `remoteControl.claude` (the other items of `remoteControl` stay).
fn apply_claude(obj: &mut Map<String, Value>, claude: &Option<String>) -> Result<(), String> {
    match (claude, obj.get_mut("remoteControl")) {
        (Some(claude), Some(Value::Object(rc))) => {
            rc.insert("claude".to_string(), Value::String(claude.clone()));
        }
        (Some(claude), None) => {
            obj.insert("remoteControl".to_string(), json!({ "claude": claude }));
        }
        (Some(_), Some(_)) => return Err("設定の file の remoteControl が object でない".to_string()),
        (None, Some(Value::Object(rc))) => {
            rc.shift_remove("claude");
        }
        (None, _) => {}
    }
    Ok(())
}

/// The config text as an object (`None` text = no file yet = empty). Anything else than a JSON object is an error.
fn parse_object(text: Option<&str>) -> Result<Map<String, Value>, String> {
    let Some(text) = text else { return Ok(Map::new()) };
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err("設定の file が JSON の object でない".to_string()),
        Err(e) => Err(format!("設定の file が JSON として不正: {e}")),
    }
}

fn read_text(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(t) => Ok(Some(t)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("設定の file を読めない: {} ({e})", path.display())),
    }
}

/// What the screen shows: the five values and whether a token is set (never the token itself).
pub fn view(text: Option<&str>) -> Result<Value, String> {
    let obj = parse_object(text)?;
    let s = |v: Option<&Value>| v.and_then(|v| v.as_str()).unwrap_or("").to_string();
    let ranges: Vec<&str> = obj
        .get("keyRanges")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    Ok(json!({
        "workspace": s(obj.get("workspace")),
        "claude": s(obj.get("remoteControl").and_then(|rc| rc.get("claude"))),
        "port": obj.get("port").and_then(|p| p.as_u64()).map(|p| p.to_string()).unwrap_or_default(),
        "keyRanges": ranges.join("\n"),
        "publicHost": s(obj.get("publicHost")),
        "tokenSet": obj.get("token").and_then(|t| t.as_str()).is_some_and(|t| !t.is_empty()),
    }))
}

pub fn load(path: &Path) -> Result<Value, String> {
    view(read_text(path)?.as_deref())
}

/// One save at a time (read, change, write).
static SAVING: Mutex<()> = Mutex::new(());

/// Writes `text` next to `path` (0600: the config can hold the token) and renames it over `path`.
fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".tmp-{}", std::process::id()));
    let tmp = path.with_file_name(name);
    let _ = fs::remove_file(&tmp);
    let written = (|| {
        let mut f = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Checks the input and writes the changed items into the config. A file that is not a JSON object is not touched.
pub fn save(path: &Path, input: &Input) -> Result<(), SaveError> {
    let changes = validate(input).map_err(SaveError::Fields)?;
    let _guard = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let mut obj = parse_object(read_text(path).map_err(SaveError::File)?.as_deref()).map_err(SaveError::File)?;
    apply(&mut obj, &changes).map_err(SaveError::File)?;
    let mut text = serde_json::to_string_pretty(&Value::Object(obj)).map_err(|e| SaveError::File(e.to_string()))?;
    text.push('\n');
    write_atomic(path, &text).map_err(|e| SaveError::File(format!("設定の file に書けない: {} ({e})", path.display())))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIELDS: [&str; 6] = ["workspace", "claude", "port", "keyRanges", "publicHost", "token"];

    fn input(v: Value) -> Input {
        Input::from_value(&v).unwrap()
    }

    fn test_dir(name: &str) -> std::path::PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("test-settings-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The table: every input either gives exactly `config` (written into an empty file) or fails on exactly `fields`.
    /// The `config` of the passing rows is what the center's schema must accept (checked against `configSchema` by hand
    /// when the table changes: the table is the meeting point of the two checks).
    #[test]
    fn the_table_of_inputs() {
        let cases: Value = serde_json::from_str(include_str!("settings_cases.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(cases.len() > 40);
        for case in cases {
            let inp = input(case["input"].clone());
            match (case["ok"].as_bool().unwrap(), validate(&inp)) {
                (true, Ok(changes)) => {
                    let mut obj = Map::new();
                    apply(&mut obj, &changes).unwrap();
                    assert_eq!(Value::Object(obj), case["config"], "case {}", case["input"]);
                }
                (false, Err(errors)) => {
                    let got: Vec<&str> = errors.keys().copied().collect();
                    let want: Vec<&str> = case["fields"].as_array().unwrap().iter().map(|f| f.as_str().unwrap()).collect();
                    assert_eq!(got, want, "case {}", case["input"]);
                    assert!(got.iter().all(|f| FIELDS.contains(f)));
                }
                (ok, got) => panic!("case {}: ok={ok} but got {got:?}", case["input"]),
            }
        }
    }

    #[test]
    fn unknown_keys_and_the_order_stay() {
        let dir = test_dir("order");
        let path = dir.join("center-server.json");
        let before = r#"{
  "zeta": 1,
  "token": "abcdefghijklmnop",
  "remoteControl": { "model": "m", "claude": "/old/claude", "maxRestarts": 3 },
  "port": 7920,
  "brokerUrl": "http://127.0.0.1:7899",
  "workspace": "/old",
  "alpha": { "b": [1, 2], "a": null }
}"#;
        fs::write(&path, before).unwrap();
        save(
            &path,
            &input(json!({"workspace": "/new", "claude": "/new/claude", "port": "", "keyRanges": "127.0.0.1\n192.168.1.0/24", "publicHost": "h.example", "tokenAction": "keep"})),
        )
        .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        // kept keys keep their place, the removed one (port) leaves no hole in the order, new ones go to the end
        let keys: Vec<&str> = v.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        assert_eq!(keys, ["zeta", "token", "remoteControl", "brokerUrl", "workspace", "alpha", "keyRanges", "publicHost"]);
        let rc: Vec<&str> = v["remoteControl"].as_object().unwrap().keys().map(|k| k.as_str()).collect();
        assert_eq!(rc, ["model", "claude", "maxRestarts"]);
        assert_eq!(v["remoteControl"], json!({"model": "m", "claude": "/new/claude", "maxRestarts": 3}));
        assert_eq!(v["zeta"], 1);
        assert_eq!(v["alpha"], json!({"b": [1, 2], "a": null}));
        assert_eq!(v["brokerUrl"], "http://127.0.0.1:7899");
        assert_eq!(v["token"], "abcdefghijklmnop");
        assert_eq!(v["workspace"], "/new");
        assert_eq!(v["keyRanges"], json!(["127.0.0.1", "192.168.1.0/24"]));
        assert!(text.ends_with("}\n"));

        // emptied fields remove their keys; the other items of remoteControl stay
        save(&path, &input(json!({"workspace": "", "claude": "", "port": "", "keyRanges": "", "publicHost": "", "tokenAction": "remove"}))).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v, json!({"zeta": 1, "remoteControl": {"model": "m", "maxRestarts": 3}, "brokerUrl": "http://127.0.0.1:7899", "alpha": {"b": [1, 2], "a": null}}));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A file with values the screen cannot show (a port as a string, ranges that are not strings), values with blanks
    /// around them and unknown keys.
    const ODD: &str = r#"{
  "zeta": [1, {"x": null}],
  "workspace": "  /w  ",
  "remoteControl": { "claude": " /c ", "model": "m" },
  "port": "7910",
  "keyRanges": ["10.0.0.0/8", 5, null, {"a": 1}, " 127.0.0.1 "],
  "publicHost": " h.example ",
  "token": "abcdefghijklmnop",
  "alpha": true
}"#;

    #[test]
    fn the_items_not_changed_stay_as_they_were() {
        let dir = test_dir("unchanged");
        let path = dir.join("center-server.json");
        let before: Value = serde_json::from_str(ODD).unwrap();
        let keys = |v: &Value| -> Vec<String> { v.as_object().unwrap().keys().cloned().collect() };

        // one field changed: only that one is written
        fs::write(&path, ODD).unwrap();
        save(&path, &input(json!({"publicHost": "new.example", "tokenAction": "keep"}))).unwrap();
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let mut want = before.clone();
        want["publicHost"] = json!("new.example");
        assert_eq!(after, want);
        assert_eq!(keys(&after), keys(&before));

        // each field alone: the other five items stay exactly as they were
        let changed = [
            ("workspace", json!({"workspace": "/x"}), "workspace", json!("/x")),
            ("claude", json!({"claude": "/x/claude"}), "remoteControl", json!({"claude": "/x/claude", "model": "m"})),
            ("port", json!({"port": "7920"}), "port", json!(7920)),
            ("keyRanges", json!({"keyRanges": "192.168.1.0/24"}), "keyRanges", json!(["192.168.1.0/24"])),
            ("token", json!({"tokenAction": "set", "token": "qrstuvwxyz012345"}), "token", json!("qrstuvwxyz012345")),
        ];
        for (name, sent, key, value) in changed {
            fs::write(&path, ODD).unwrap();
            save(&path, &input(sent)).unwrap();
            let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            let mut want = before.clone();
            want[key] = value;
            assert_eq!(after, want, "{name}");
            assert_eq!(keys(&after), keys(&before), "{name}");
        }

        // nothing changed (the token kept): every value, the order and the unknown keys stay
        for sent in [json!({"tokenAction": "keep"}), json!({}), json!({"workspace": null, "port": null, "tokenAction": "keep"})] {
            fs::write(&path, ODD).unwrap();
            save(&path, &input(sent.clone())).unwrap();
            let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(after, before, "{sent}");
            assert_eq!(keys(&after), keys(&before), "{sent}");
        }

        // removing one item leaves the others
        fs::write(&path, ODD).unwrap();
        save(&path, &input(json!({"port": "", "tokenAction": "remove"}))).unwrap();
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let mut want = before.as_object().unwrap().clone();
        want.shift_remove("port");
        want.shift_remove("token");
        assert_eq!(after, Value::Object(want));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_the_sent_fields_are_checked() {
        let dir = test_dir("checked");
        let path = dir.join("center-server.json");
        // values in the file the check would refuse do not stop a save of another field, and stay
        let odd = r#"{"workspace":"relative","port":"0","keyRanges":["not a range"],"remoteControl":"x"}"#;
        fs::write(&path, odd).unwrap();
        save(&path, &input(json!({"publicHost": "h", "tokenAction": "keep"}))).unwrap();
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(after, json!({"workspace": "relative", "port": "0", "keyRanges": ["not a range"], "remoteControl": "x", "publicHost": "h"}));
        // a sent field is checked as before: nothing is written
        fs::write(&path, ODD).unwrap();
        for (sent, field) in [
            (json!({"port": "0"}), "port"),
            (json!({"port": "70000"}), "port"),
            (json!({"workspace": "rel"}), "workspace"),
            (json!({"keyRanges": "10.0.0.0/8\nbad"}), "keyRanges"),
            (json!({"tokenAction": "set", "token": "short"}), "token"),
        ] {
            match save(&path, &input(sent.clone())) {
                Err(SaveError::Fields(e)) => assert_eq!(e.keys().copied().collect::<Vec<_>>(), [field], "{sent}"),
                other => panic!("{sent}: {other:?}"),
            }
            assert_eq!(fs::read_to_string(&path).unwrap(), ODD, "{sent}");
        }
        // a sent value is trimmed as before
        save(&path, &input(json!({"workspace": "  /n  "}))).unwrap();
        let after: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(after["workspace"], "/n");
        assert_eq!(after["publicHost"], " h.example ");
        assert_eq!(after["port"], "7910");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_field_not_sent_is_not_changed() {
        assert_eq!(input(json!({})), Input::default());
        assert_eq!(input(json!({"port": null})), Input::default());
        assert_eq!(input(json!({"port": ""})), Input { port: Some(String::new()), ..Input::default() });
        assert!(Input::from_value(&json!({"port": 7910})).is_err());
        let c = validate(&Input::default()).unwrap();
        assert_eq!(c, Changes { workspace: None, claude: None, port: None, key_ranges: None, public_host: None, token: TokenChange::Keep });
    }

    #[test]
    fn the_token_changes_only_when_asked() {
        let mut obj = parse_object(Some(r#"{"token":"abcdefghijklmnop"}"#)).unwrap();
        let base = json!({"workspace": "", "claude": "", "port": "", "keyRanges": "", "publicHost": ""});
        let with = |action: &str, token: &str| {
            let mut v = base.clone();
            v["tokenAction"] = json!(action);
            v["token"] = json!(token);
            validate(&input(v))
        };
        // keep: whatever is in the field, the token stays
        apply(&mut obj, &with("keep", "ignored").unwrap()).unwrap();
        assert_eq!(obj["token"], "abcdefghijklmnop");
        apply(&mut obj, &with("set", " qrstuvwxyz012345 ").unwrap()).unwrap();
        assert_eq!(obj["token"], "qrstuvwxyz012345");
        // too short, or "set" with nothing typed: refused
        assert!(with("set", "short").unwrap_err().contains_key("token"));
        assert!(with("set", "").unwrap_err().contains_key("token"));
        apply(&mut obj, &with("remove", "").unwrap()).unwrap();
        assert!(obj.get("token").is_none());
    }

    #[test]
    fn the_screen_never_gets_the_token() {
        let v = view(Some(r#"{"token":"abcdefghijklmnop","workspace":"/w","remoteControl":{"claude":"/c"},"port":7920,"keyRanges":["127.0.0.1","10.0.0.0/8"],"publicHost":"h"}"#)).unwrap();
        assert_eq!(v, json!({"workspace": "/w", "claude": "/c", "port": "7920", "keyRanges": "127.0.0.1\n10.0.0.0/8", "publicHost": "h", "tokenSet": true}));
        assert!(!v.to_string().contains("abcdefghijklmnop"));
        // no file yet, or an empty config: every field empty
        let empty = json!({"workspace": "", "claude": "", "port": "", "keyRanges": "", "publicHost": "", "tokenSet": false});
        assert_eq!(view(None).unwrap(), empty);
        assert_eq!(view(Some("{}")).unwrap(), empty);
    }

    #[test]
    fn a_file_that_is_not_json_is_left_alone() {
        let dir = test_dir("broken");
        let path = dir.join("center-server.json");
        let ok = input(json!({"workspace": "/w", "claude": "", "port": "", "keyRanges": "", "publicHost": "", "tokenAction": "keep"}));
        for broken in ["{ \"port\": 79", "", "[1, 2]", "\"text\"", r#"{"remoteControl": "x"}"#] {
            fs::write(&path, broken).unwrap();
            let with_claude = Input { claude: Some("/c".to_string()), ..ok.clone() };
            assert!(matches!(save(&path, &with_claude), Err(SaveError::File(_))), "{broken}");
            assert_eq!(fs::read_to_string(&path).unwrap(), broken);
        }
        assert!(load(&path).is_ok());
        fs::write(&path, "{ broken").unwrap();
        assert!(load(&path).unwrap_err().contains("JSON として不正"));
        // an input that does not pass writes nothing either
        fs::write(&path, "{}").unwrap();
        let bad = Input { port: Some("0".to_string()), ..ok.clone() };
        assert!(matches!(save(&path, &bad), Err(SaveError::Fields(_))));
        assert_eq!(fs::read_to_string(&path).unwrap(), "{}");
        // nothing left next to it
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_saved_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = test_dir("mode");
        let path = dir.join("center-server.json");
        let inp = input(json!({"workspace": "/w", "claude": "", "port": "7920", "keyRanges": "", "publicHost": "", "tokenAction": "set", "token": "abcdefghijklmnop"}));
        // no file yet: created, 0600
        save(&path, &inp).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        // a file someone made readable by others: private again after a save
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        save(&path, &inp).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(
            serde_json::from_str::<Value>(&fs::read_to_string(&path).unwrap()).unwrap(),
            json!({"workspace": "/w", "port": 7920, "token": "abcdefghijklmnop"})
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_at_the_same_time_do_not_lose_the_file() {
        let dir = test_dir("parallel");
        let path = dir.join("center-server.json");
        fs::write(&path, r#"{"keep": true}"#).unwrap();
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let inp = input(json!({"workspace": format!("/w{i}"), "claude": "", "port": "", "keyRanges": "", "publicHost": "", "tokenAction": "keep"}));
                    save(&path, &inp).unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["keep"], true);
        assert!(v["workspace"].as_str().unwrap().starts_with("/w"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
