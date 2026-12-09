//! The texts of the update, from the state alone (`Snapshot`): the entries of the submenu "center を更新" and the line of
//! the confirmation window.

use crate::clock;
use crate::update::Snapshot;
use crate::update_run::{Phase, Run};

/// A menu entry is one line: a longer reason is cut there (the whole one is in the window, the log and `status.json`).
const REASON_MAX: usize = 60;

/// One entry: the text, and whether it can be pressed.
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct Entry {
    pub text: String,
    pub enabled: bool,
}

/// The entries of the submenu, in order.
#[derive(Debug, PartialEq, Eq, Clone)]
pub struct MenuView {
    pub current: Entry,
    pub latest: Entry,
    pub check: Entry,
    pub update: Entry,
    pub last: Entry,
}

pub fn menu(s: &Snapshot) -> MenuView {
    let label = |text: String| Entry { text, enabled: false };
    MenuView {
        current: label(current(s)),
        latest: label(latest(s)),
        check: Entry { text: "更新を確認".into(), enabled: !s.checking && !s.busy },
        update: update(s),
        last: label(format!("最後の更新: {}", last(s, REASON_MAX))),
    }
}

fn current(s: &Snapshot) -> String {
    match s.center {
        Some(c) if c == s.app => format!("現在の版: {c}"),
        Some(c) => format!("現在の版: {c}（app は {}）", s.app),
        None => format!("現在の版: 確かめられない（app は {}）", s.app),
    }
}

fn latest(s: &Snapshot) -> String {
    if s.checking {
        return "最新: 確認中…".into();
    }
    match &s.checked {
        None => "最新: 未確認".into(),
        Some(c) => {
            let found = c.result.as_ref().map_or_else(|why| cut(why, REASON_MAX), |l| l.version.to_string());
            format!("最新: {found}（確認: {}）", clock::local_label(c.at))
        }
    }
}

fn update(s: &Snapshot) -> Entry {
    let off = |text: &str| Entry { text: text.into(), enabled: false };
    if s.busy {
        return off("更新中…");
    }
    if s.checking {
        return off("更新…");
    }
    match (s.newer(), &s.checked) {
        (Some(l), _) => Entry { text: format!("{} に更新…", l.version), enabled: true },
        (None, Some(c)) if c.result.is_ok() => off("最新の版を使っている"),
        _ => off("更新…"),
    }
}

/// How the last update went, or how far the running one is. `max`: the length of the reason.
pub fn last(s: &Snapshot, max: usize) -> String {
    if let Some(why) = &s.helper_error {
        return format!("失敗（{}）", cut(why, max));
    }
    let Some(run) = &s.run else {
        return if s.busy { "始めている…".into() } else { "無し".into() };
    };
    let to = &run.to;
    if run.phase == Phase::RolledBack {
        // The helper's reason already ends with "前の版（…）に戻した": say it once, in the head.
        let (reason, back) = rolled_back(&run.message);
        return format!("失敗 {to}。{back}{}", detail_of(reason, run, max));
    }
    let detail = detail(run, max);
    match run.phase {
        Phase::Running => format!("{to} への更新の途中（{}）", stage(&run.state)),
        Phase::Succeeded => format!("成功 {to}{detail}"),
        Phase::Failed => format!("失敗 {to}{detail}"),
        Phase::RolledBack => format!("失敗 {to}。前の版に戻した{detail}"),
        Phase::RollbackFailed => format!("失敗 {to}。前の版に戻せなかった{detail}"),
        Phase::Stalled => format!("途中で止まった {to}（段階: {}）", stage(&run.state)),
    }
}

/// The reason of a rolled-back run without its own "前の版（…）に戻した", and the head that says it
/// (with the version when the reason named it).
fn rolled_back(message: &str) -> (&str, String) {
    const DEFAULT: &str = "前の版に戻した";
    let Some(rest) = message.strip_suffix("に戻した") else { return (message, DEFAULT.into()) };
    let Some(i) = rest.rfind("前の版") else { return (message, DEFAULT.into()) };
    let back = &message[i..];
    let reason = message[..i].trim_end().trim_end_matches('。').trim_end();
    (reason, back.into())
}

/// `（理由、12/8 12:30）` with what is there.
fn detail(run: &Run, max: usize) -> String {
    detail_of(&run.message, run, max)
}

fn detail_of(message: &str, run: &Run, max: usize) -> String {
    let parts: Vec<String> =
        [Some(cut(message, max)).filter(|m| !m.is_empty()), run.updated_at.map(clock::local_label)].into_iter().flatten().collect();
    if parts.is_empty() {
        String::new()
    } else {
        format!("（{}）", parts.join("、"))
    }
}

fn stage(state: &str) -> &str {
    match state {
        "downloading" => "取得",
        "checking" => "検査",
        "staging" => "準備",
        "stopping" => "center の停止",
        "replacing" => "入れ替え",
        "starting" => "起動",
        "verifying" => "起動の確かめ",
        "rolling_back" => "前の版に戻す",
        other => other,
    }
}

/// One line of at most `max` characters.
fn cut(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    line.chars().take(max).chain(['…']).collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::update::Checked;
    use crate::update_release::tests::release;
    use crate::update_release::{parse_latest, Version};
    use crate::update_run::parse_run;

    const AT: i64 = 1_796_699_045;

    /// An app and a center of 0.1.80, nothing looked up, no update yet.
    pub fn idle() -> Snapshot {
        let v = Version::parse("0.1.80").unwrap();
        Snapshot { app: v, center: Some(v), checked: None, checking: false, busy: false, run: None, helper_error: None }
    }

    pub fn found(version: &str) -> Option<Checked> {
        Some(Checked { at: AT, result: parse_latest(&release(version).to_string()) })
    }

    fn run(state: &str, message: &str, alive: bool) -> Option<Run> {
        let text = format!(r#"{{"state":"{state}","to":"0.1.81","updatedAt":"2026-12-08T03:04:05Z","pid":1,"message":"{message}"}}"#);
        parse_run(&text, |_| alive)
    }

    fn entry(text: impl Into<String>, enabled: bool) -> Entry {
        Entry { text: text.into(), enabled }
    }

    #[test]
    fn before_the_first_check_only_the_check_can_be_pressed() {
        assert_eq!(
            menu(&idle()),
            MenuView {
                current: entry("現在の版: 0.1.80", false),
                latest: entry("最新: 未確認", false),
                check: entry("更新を確認", true),
                update: entry("更新…", false),
                last: entry("最後の更新: 無し", false),
            }
        );
    }

    #[test]
    fn the_current_version_is_the_centers() {
        assert_eq!(menu(&Snapshot { center: Version::parse("0.1.79"), ..idle() }).current.text, "現在の版: 0.1.79（app は 0.1.80）");
        assert_eq!(menu(&Snapshot { center: None, ..idle() }).current.text, "現在の版: 確かめられない（app は 0.1.80）");
    }

    #[test]
    fn a_newer_version_can_be_pressed() {
        let at = clock::local_label(AT);
        let m = menu(&Snapshot { checked: found("0.1.81"), ..idle() });
        assert_eq!(m.latest, entry(format!("最新: 0.1.81（確認: {at}）"), false));
        assert_eq!(m.check, entry("更新を確認", true));
        assert_eq!(m.update, entry("0.1.81 に更新…", true));
        // the same or an older one cannot
        for v in ["0.1.80", "0.1.79"] {
            let m = menu(&Snapshot { checked: found(v), ..idle() });
            assert_eq!(m.latest.text, format!("最新: {v}（確認: {at}）"));
            assert_eq!(m.update, entry("最新の版を使っている", false));
        }
        // the app is the latest, the center that runs is an older one
        let m = menu(&Snapshot { center: Version::parse("0.1.79"), checked: found("0.1.80"), ..idle() });
        assert_eq!(m.update, entry("0.1.80 に更新…", true));
        // the center did not say its version: the app's counts
        assert!(menu(&Snapshot { center: None, checked: found("0.1.81"), ..idle() }).update.enabled);
        assert!(!menu(&Snapshot { center: None, checked: found("0.1.80"), ..idle() }).update.enabled);
    }

    #[test]
    fn nothing_can_be_pressed_during_a_check() {
        let m = menu(&Snapshot { checking: true, checked: found("0.1.81"), ..idle() });
        assert_eq!(m.latest.text, "最新: 確認中…");
        assert!(!m.check.enabled);
        assert_eq!(m.update, entry("更新…", false));
    }

    #[test]
    fn a_failed_check_shows_the_reason_and_can_be_repeated() {
        let failed = |why: &str| Some(Checked { at: AT, result: Err(why.into()) });
        let m = menu(&Snapshot { checked: failed("GitHub に通信できない: curl: (6)\nx"), ..idle() });
        assert_eq!(m.latest.text, format!("最新: GitHub に通信できない: curl: (6) x（確認: {}）", clock::local_label(AT)));
        assert!(m.check.enabled);
        assert_eq!(m.update, entry("更新…", false));
        let long = menu(&Snapshot { checked: failed(&"あ".repeat(61)), ..idle() }).latest.text;
        assert!(long.contains(&("あ".repeat(60) + "…")), "{long}");
    }

    #[test]
    fn nothing_can_be_pressed_during_an_update() {
        let m = menu(&Snapshot { checked: found("0.1.81"), busy: true, run: run("staging", "", true), ..idle() });
        assert_eq!(m.check, entry("更新を確認", false));
        assert_eq!(m.update, entry("更新中…", false));
        assert_eq!(m.last.text, "最後の更新: 0.1.81 への更新の途中（準備）");
        // started, no report yet
        assert_eq!(menu(&Snapshot { busy: true, ..idle() }).last.text, "最後の更新: 始めている…");
    }

    #[test]
    fn the_last_result_stays() {
        let at = clock::local_label(AT);
        let last = |run| menu(&Snapshot { run, ..idle() }).last.text;
        assert_eq!(last(run("succeeded", "", false)), format!("最後の更新: 成功 0.1.81（{at}）"));
        // a success can come with something to do
        assert_eq!(last(run("succeeded", "つながらない物が在る", true)), format!("最後の更新: 成功 0.1.81（つながらない物が在る、{at}）"));
        assert_eq!(last(run("failed", "sha256 が違う", false)), format!("最後の更新: 失敗 0.1.81（sha256 が違う、{at}）"));
        assert_eq!(last(run("rolled_back", "起動しない", false)), format!("最後の更新: 失敗 0.1.81。前の版に戻した（起動しない、{at}）"));
        // the helper's reason ends with "前の版（…）に戻した" (update-center.sh): it is said once, not twice
        assert_eq!(
            last(run("rolled_back", "新しい版が起動しない。前の版（0.1.80）に戻した", false)),
            format!("最後の更新: 失敗 0.1.81。前の版（0.1.80）に戻した（新しい版が起動しない、{at}）")
        );
        let long = last(run("rolled_back", &format!("{}。前の版（0.1.80）に戻した", "あ".repeat(70)), false));
        assert_eq!(long.matches("前の版").count(), 1, "{long}");
        assert!(long.contains(&("あ".repeat(60) + "…")), "{long}");
        assert_eq!(last(run("rolled_back", "", false)), format!("最後の更新: 失敗 0.1.81。前の版に戻した（{at}）"));
        assert_eq!(last(run("rollback_failed", "", false)), format!("最後の更新: 失敗 0.1.81。前の版に戻せなかった（{at}）"));
        assert_eq!(last(run("replacing", "", false)), "最後の更新: 途中で止まった 0.1.81（段階: 入れ替え）");
        assert_eq!(menu(&Snapshot { helper_error: Some("x".into()), ..idle() }).last.text, "最後の更新: 失敗（x）");
        // after an end, the next update can be started
        for state in ["succeeded", "failed", "rolled_back", "rollback_failed", "replacing"] {
            assert!(menu(&Snapshot { checked: found("0.1.81"), run: run(state, "", false), ..idle() }).update.enabled, "{state}");
        }
    }
}
