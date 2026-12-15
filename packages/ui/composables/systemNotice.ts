// claude の stream-json の system の通知（center は code "system:<subtype>" の notice にする）を、会話の一覧にどう出すかの表（Vue・DOM を import しない）。
// hide = 一覧に独立した行を出さない（進み具合・内部の知らせ）。group = 続く物を 1 行「通知 N 件」にまとめる。show = 利用者が知る必要が在るので独立して出す。
// 表に無い subtype は group。保存済みの event は書き換えず、読む時にこの表で分ける（過去の会話も同じに見える）。
// subtype の一覧の元: claude 2.1.330 の本体の system の schema（subtype の literal を全部）。
import type { ConversationEvent } from "../types/conversation";

export type NoticeClass = "hide" | "group" | "show";

export const SYSTEM_NOTICE_CLASS: Readonly<Record<string, NoticeClass>> = {
  // 出さない: 進み具合・内部の状態・UI の指示
  permission_check_status: "hide", // 許可の判定が約 4 秒続いた間の checking → done（動作中のツールの行に「許可を確認中」を出す）
  init: "hide", status: "hide", thinking: "hide", thinking_tokens: "hide",
  background_tasks_changed: "hide", task_progress: "hide", task_list_statuses: "hide", task_summary: "hide",
  task_started: "hide", task_updated: "hide", task_notification: "hide",
  task_started_foreground_shell: "hide", task_notification_foreground_shell: "hide",
  hook_started: "hide", hook_progress: "hide", hook_response: "hide",
  commands_changed: "hide", session_metadata: "hide", session_title_changed: "hide", session_state_changed: "hide",
  per_turn_effort_changed: "hide", files_persisted: "hide", file_snapshot: "hide",
  code_change_published: "hide", elicitation_complete: "hide", control_request_progress: "hide", feedback_draft_queued: "hide",
  vcs_state_changed: "hide", shell_cwd: "hide", dev_intent: "hide", turn_preempted: "hide", turn_duration: "hide",
  post_turn_summary: "hide", cloud_session_delta: "hide", upgrade_relay_marker: "hide",
  ui_focus: "hide", ui_invalidate: "hide", ui_log: "hide", ui_notify: "hide", ui_notify_cancel: "hide",
  ui_panes: "hide", ui_placed: "hide", ui_scroll: "hide", ui_status: "hide", ui_toast: "hide",
  // 独立して出す: 拒否・API の再試行と失敗・圧縮・利用者が知る必要が在る物
  api_retry: "show", file_attachments_missing: "show", compact_failed: "show", api_error: "show", permission_denied: "show", compact: "show", compact_boundary: "show",
  model_refusal_fallback: "show", model_refusal_no_fallback: "show", session_writes_lost: "show", mirror_error: "show",
  instruction_size_warning: "show", model_fallback: "show", worker_shutting_down: "show", late_allow_not_run: "show", agents_killed: "show",
  // まとめる: 上の 2 つ以外（informational・notification・local_command_output・memory_*・plugin_install・scheduled_task_fire 等と、表に無い物）
  informational: "group", notification: "group", local_command_output: "group", memory_recall: "group", memory_saved: "group",
  peer_message_hold: "group", model_consent_fallback: "group", permission_retry: "group", plugin_install: "group",
  scheduled_task_fire: "group", stop_hook_summary: "group", away_summary: "group", inherited_asks_settled: "group", turn_handoff_available: "group",
  slack_tag_title: "group", tool_host_result: "group",
};

/**
 * system でない行の type（center は code "unknown_line"・text = type の名前の notice にする）の分類。表に無い type は group（「通知 N 件」）。
 * 進み具合・内部の状態だけの物は hide（claude 2.1.330 の本体の出力の type。center の SILENT_LINE_TYPES と同じ顔ぶれ。保存済みの event もこの表で隠す）。
 */
export const NON_SYSTEM_LINE_CLASS: Readonly<Record<string, NoticeClass>> = {
  tool_progress: "hide", keep_alive: "hide", ping: "hide", stream_request_start: "hide", compact_progress: "hide",
  sdk_status: "hide", session_state_changed: "hide", prompt_suggestion: "hide", command_lifecycle: "hide", rate_limit_event: "hide",
};

const PREFIX = "system:";

/** notice の event の分類。system 由来でない notice（api_retry・permission_denied・auth_required 等）は show。notice でなければ null。 */
export function noticeClassOf(e: ConversationEvent): NoticeClass | null {
  if (e.kind !== "notice") return null;
  if (e.code === "unknown_line") {
    if (e.level === "error") return "show";
    const u = NON_SYSTEM_LINE_CLASS[e.text] ?? "group";
    return u === "group" && e.level === "warn" ? "show" : u;
  }
  if (!e.code.startsWith(PREFIX)) return "show";
  const sub = e.code.slice(PREFIX.length);
  const c: NoticeClass = sub.startsWith("hook_") || sub.startsWith("ui_") ? "hide" : (SYSTEM_NOTICE_CLASS[sub] ?? "group");
  // 重さが error の物は、出さない種類でも独立して出す。warn はまとめる種類だけ独立して出す（hide の warn は出さない）
  if (e.level === "error") return "show";
  if (c === "group" && e.level === "warn") return "show";
  return c;
}

/** 許可の判定の途中の印。center は新しい物の text を "checking" / "done" にする（保存済みの古い物は subtype の名前のままなので、どちらでもない = 印にしない）。 */
export function permissionCheckOf(e: ConversationEvent): "checking" | "done" | null {
  if (e.kind !== "notice" || e.code !== `${PREFIX}permission_check_status`) return null;
  return e.text === "checking" ? "checking" : e.text === "done" ? "done" : null;
}

/** まとめた通知の 1 件の見出しと中身（開いた時）。 */
export function noticeLineOf(e: Extract<ConversationEvent, { kind: "notice" }>): string {
  const sub = e.code.startsWith(PREFIX) ? e.code.slice(PREFIX.length) : e.code;
  return e.text === "" ? sub : e.text.startsWith(sub) ? e.text : `${sub}: ${e.text}`;
}
