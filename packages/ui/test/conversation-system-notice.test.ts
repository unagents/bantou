import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rowsOf } from "../composables/conversationView";
import { barPermissionCheckingOf, groupToolRuns, noticeGroupOpen, noticeGroupToggleKeys, permissionCheckPlaceOf, rowSeqOf } from "../composables/toolRun";
import { NON_SYSTEM_LINE_CLASS, noticeClassOf } from "../composables/systemNotice";
import type { ConversationEvent } from "../types/conversation";

let seq = 0;
const ev = (body: Record<string, unknown>): ConversationEvent => ({ seq: ++seq, at: seq, sessionId: "s", ...body }) as ConversationEvent;
const user = (text: string) => ev({ kind: "user_message", text, from: { kind: "web" }, queued: false });
const call = (id: string) => ev({ kind: "tool_call", toolUseId: id, name: "Bash", input: { command: "ls" } });
const result = (id: string) => ev({ kind: "tool_result", toolUseId: id, content: "x", isError: false });
const notice = (code: string, text: string, level = "info") => ev({ kind: "notice", level, code, text });
const pcs = (text: string) => notice("system:permission_check_status", text);
const rows = (events: ConversationEvent[]) => groupToolRuns(rowsOf(events));
const types = (events: ConversationEvent[]) => rows(events).map((r) => r.type);

describe("system notices", () => {
  test("permission_check_status 2 回・6 回でも独立した行は 0（保存済みの古い text でも）", () => {
    for (const t of [["permission_check_status", "permission_check_status"], ["checking", "done", "checking", "done", "checking", "done"]]) {
      const out = rows([user("q"), call("a"), result("a"), ...t.map(pcs)]);
      assert.equal(out.filter((r) => r.type === "event" && r.event.kind === "notice").length, 0);
      assert.deepEqual(out.map((r) => r.type), ["event", "toolrun"]);
    }
  });

  test("判定の間だけ、動作中の道具の行に checking。done で消える", () => {
    const running = rows([user("q"), call("a"), pcs("checking")]);
    assert.equal((running[1] as { checking?: boolean }).checking, true);
    const done = rows([user("q"), call("a"), pcs("checking"), pcs("done"), result("a")]);
    assert.equal((done[1] as { checking?: boolean }).checking, undefined);
    assert.equal(barPermissionCheckingOf([user("q"), call("a"), pcs("checking")]), false);
    assert.equal(barPermissionCheckingOf([user("q"), pcs("checking")]), true);
    assert.equal(barPermissionCheckingOf([user("q"), pcs("checking"), pcs("done")]), false);
  });

  test("知らない通知 3 つは 1 行「通知 N 件」", () => {
    const out = rows([user("q"), notice("system:a_new", "a_new"), notice("system:b_new", "b_new: {}"), notice("system:c_new", "c_new")]);
    assert.deepEqual(out.map((r) => r.type), ["event", "notices"]);
    assert.equal((out[1] as { notices: unknown[] }).notices.length, 3);
  });

  test("ツールのまとめの途中に来た通知は、まとめを割らず中へ入る", () => {
    const out = rows([user("q"), call("a"), result("a"), notice("system:a_new", "a_new"), call("b"), result("b")]);
    assert.deepEqual(out.map((r) => r.type), ["event", "toolrun"]);
    const run = out[1] as { items: unknown[]; notices?: unknown[] };
    assert.equal(run.items.length, 2);
    assert.equal(run.notices?.length, 1);
  });

  test("独立して出す物は消えない", () => {
    const shown = [notice("api_retry", "再試行", "warn"), notice("permission_denied", "拒否", "warn"), notice("auth_required", "login", "error"), notice("system:compact", "compact"), notice("system:api_error", "x", "error"), notice("assistant:rate_limit", "x", "error")];
    for (const n of shown) assert.equal(noticeClassOf(n), "show");
    assert.equal(rows([user("q"), ...shown]).filter((r) => r.type === "event" && r.event.kind === "notice").length, shown.length);
  });

  test("表に無い subtype は group、hook_ / ui_ は hide", () => {
    assert.equal(noticeClassOf(notice("system:zzz", "zzz")), "group");
    assert.equal(noticeClassOf(notice("system:hook_x", "x")), "hide");
    assert.equal(noticeClassOf(notice("system:ui_whatever", "x")), "hide");
  });

  test("model_fallback は独立して出す、peer_message_hold はまとめる", () => {
    assert.equal(noticeClassOf(notice("system:model_fallback", "x")), "show");
    assert.equal(noticeClassOf(notice("system:peer_message_hold", "x")), "group");
  });

  test("warn / error の重さの通知は、まとめる種類でも独立して出す（hide は変えない）", () => {
    for (const sub of ["informational", "notification", "zzz_new"]) {
      assert.equal(noticeClassOf(notice(`system:${sub}`, "x", "warn")), "show");
      assert.equal(noticeClassOf(notice(`system:${sub}`, "x", "error")), "show");
      assert.equal(noticeClassOf(notice(`system:${sub}`, "x", "info")), "group");
    }
    assert.equal(noticeClassOf(notice("system:permission_check_status", "checking", "warn")), "hide");
  });

  test("done が来ないまま turn の終わり・中断・停止・再起動で、許可を確認中が残らない", () => {
    const ends = [
      ev({ kind: "turn_end", result: "success" }),
      ev({ kind: "turn_end", result: "interrupted" }),
      ev({ kind: "status", state: "stopped" }),
      ev({ kind: "divider", reason: "restart" }),
    ];
    for (const end of ends) {
      assert.equal(barPermissionCheckingOf([user("q"), pcs("checking"), end]), false, JSON.stringify(end));
      const out = rows([user("q"), call("a"), pcs("checking"), end]);
      assert.equal(out.some((r) => (r as { checking?: boolean }).checking), false, JSON.stringify(end));
    }
  });

  test("rowSeqOf は通知の行の seq を返す", () => {
    const n1 = notice("system:a_new", "a_new");
    const out = rows([user("q"), n1, notice("system:b_new", "b_new")]);
    assert.equal(rowSeqOf(out[1]!), n1.seq);
    assert.equal(out.every((r) => rowSeqOf(r) !== undefined), true);
  });
});

const pcsId = (text: string, toolUseId: string, agentId?: string) => ev({ kind: "notice", level: "info", code: "system:permission_check_status", text, toolUseId, ...(agentId ? { agentId } : {}) });
const checkingRows = (events: ConversationEvent[]) => rows(events).filter((r) => (r as { checking?: boolean }).checking).length;

describe("S5 review fixes", () => {
  test("1 分類: 添付・保存失敗・plugin 失敗・圧縮失敗は独立、error は hide でも独立、warn の hide は出さない", () => {
    assert.equal(noticeClassOf(notice("system:file_attachments_missing", "x", "warn")), "show");
    assert.equal(noticeClassOf(notice("system:files_persisted", "x", "error")), "show");
    assert.equal(noticeClassOf(notice("system:files_persisted", "x", "info")), "hide");
    assert.equal(noticeClassOf(notice("system:plugin_install", "x", "error")), "show");
    assert.equal(noticeClassOf(notice("system:plugin_install", "x", "info")), "group");
    assert.equal(noticeClassOf(notice("system:compact_failed", "x", "error")), "show");
    assert.equal(noticeClassOf(notice("system:task_progress", "x", "error")), "show");
    assert.equal(noticeClassOf(notice("system:task_progress", "x", "warn")), "hide");
  });

  test("2 tool_use_id ごと: 並列 a・b で done(a) の後も b は出たまま。subagent 内（agentId）は帯", () => {
    const evs = [user("q"), call("a"), call("b"), pcsId("checking", "a"), pcsId("checking", "b"), pcsId("done", "a")];
    const p = permissionCheckPlaceOf(evs);
    assert.deepEqual([...p.toolIds], ["b"]);
    assert.equal(p.bar, false);
    assert.equal(checkingRows(evs), 1);
    const sub = [user("q"), call("a"), pcsId("checking", "x", "ag1")];
    assert.equal(permissionCheckPlaceOf(sub).bar, true);
    assert.equal(checkingRows(sub), 0);
    assert.equal(permissionCheckPlaceOf([user("q"), call("a"), pcs("checking")]).toolIds.has("a"), true);
  });

  test("3 消える条件: 利用者の発言・assistant の文・ask・その道具の結果・idle", () => {
    const base = [user("q"), call("a"), pcsId("checking", "a")];
    const ends = [
      user("next"),
      ev({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "hi" }),
      ev({ kind: "ask", askId: "k", type: "permission", toolName: "Bash", input: {} }),
      result("a"),
      ev({ kind: "status", state: "idle" }),
    ];
    assert.equal(checkingRows(base), 1);
    for (const end of ends) {
      const evs = [...base, end];
      const p = permissionCheckPlaceOf(evs);
      assert.equal(p.toolIds.size + (p.bar ? 1 : 0), 0, JSON.stringify(end));
    }
  });

  test("4 行と帯の片方だけ", () => {
    for (const evs of [[user("q"), call("a"), pcsId("checking", "a")], [user("q"), pcsId("checking", "zz")], [user("q"), call("a"), pcsId("checking", "a", "ag")], [user("q"), call("a"), call("b"), pcsId("checking", "a"), pcsId("checking", "q", "ag")]]) {
      const inRow = checkingRows(evs) > 0;
      const p = permissionCheckPlaceOf(evs);
      assert.equal(inRow, p.toolIds.size > 0);
      assert.equal(barPermissionCheckingOf(evs), p.bar);
    }
    const one = [user("q"), call("a"), pcsId("checking", "a")];
    assert.equal(checkingRows(one) > 0 && barPermissionCheckingOf(one), false);
  });

  test("6 開閉の key は先頭が変わっても保つ", () => {
    const n = (s: number) => ev({ kind: "notice", level: "info", code: "system:x_new", text: "x" , seq: s }) as never;
    const a = n(100), b = n(101), c = n(99);
    const open = new Set<string>();
    const isOpen = (k: string) => open.has(k);
    noticeGroupToggleKeys(isOpen, [a, b]).forEach((k) => open.add(k));
    assert.equal(noticeGroupOpen(isOpen, [a, b]), true);
    assert.equal(noticeGroupOpen(isOpen, [c, a, b]), true); // 過去を読み足して先頭が替わる
    const d = n(102);
    assert.equal(noticeGroupOpen(isOpen, [a, b, d]), true); // 増える
    noticeGroupToggleKeys(isOpen, [c, a, b]).forEach((k) => open.delete(k));
    assert.equal(noticeGroupOpen(isOpen, [c, a, b]), false);
  });
});

test("rate_limit の notice（center が日本語で出す物）は show、rate_limit_event の unknown_line はもう hide でない", () => {
  assert.equal(noticeClassOf({ kind: "notice", level: "warn", code: "rate_limit", text: "使用量の上限に近い" } as never), "show");
  assert.notEqual(NON_SYSTEM_LINE_CLASS["rate_limit_event"], "hide");
});
