import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationApi } from "../api/conversation";
import { fromGql } from "../api/conversation";
import {
  askInputSummaryOf, askKindOf, conflictLineOf, gateOf, permissionReply, planReply, questionReply, questionsComplete, questionsOf, REMEMBER_LABEL, resolvedLineOf, toggleChoice,
} from "../composables/conversationAsk";
import { createConversationStore } from "../composables/conversationStore";
import { rowsOf, type AskEvent } from "../composables/conversationView";
import type { AnswerAskResult, AskReply, ConversationEvent, ConversationLiveItem, PendingAsk } from "../types/conversation";

const ask = (seq: number, askId: string, extra: Partial<AskEvent> = {}): ConversationEvent =>
  ({ kind: "ask", seq, at: seq, sessionId: "s", askId, type: "permission", toolName: "Bash", input: { command: "ls" }, ...extra }) as ConversationEvent;
const resolved = (seq: number, askId: string, decision: "allow" | "deny" | "answered" | "cancelled", by = { kind: "web" }): ConversationEvent =>
  ({ kind: "ask_resolved", seq, at: seq, sessionId: "s", askId, decision, by });

test("permission の返事: 許可 / 拒否（理由は任意）/ 今後も許可", () => {
  assert.deepEqual(permissionReply("allow"), { decision: "allow" });
  assert.deepEqual(permissionReply("deny"), { decision: "deny" });
  assert.deepEqual(permissionReply("deny", "  "), { decision: "deny" });
  assert.deepEqual(permissionReply("deny", "危ない"), { decision: "deny", message: "危ない" });
  assert.deepEqual(permissionReply("always"), { decision: "allow", remember: true });
  assert.match(REMEMBER_LABEL, /この dir の設定に書く/);
});

test("plan の返事: 承認 = allow、差し戻し = deny + 理由", () => {
  assert.deepEqual(planReply(true), { decision: "allow" });
  assert.deepEqual(planReply(false, "テストを先に"), { decision: "deny", message: "テストを先に" });
  assert.deepEqual(planReply(false), { decision: "deny" });
});

test("question の返事: answers は 質問の文 → 選んだ label の配列（R36 low6: 複数選択を 1 つの文字列に繋がない）", () => {
  const qs = questionsOf({
    questions: [
      { question: "言語は?", header: "lang", options: [{ label: "TS", description: "typed" }, { label: "Go" }], multiSelect: false },
      { question: "対象は?", options: [{ label: "web" }, { label: "desktop" }], multiSelect: true },
      { bad: true },
    ],
  });
  assert.equal(qs.length, 2);
  assert.equal(qs[0]!.multiSelect, false);
  assert.equal(qs[1]!.multiSelect, true);
  let a = toggleChoice([], "TS", false);
  a = toggleChoice(a, "Go", false);
  assert.deepEqual(a, ["Go"]);
  let b = toggleChoice([], "web", true);
  b = toggleChoice(b, "desktop", true);
  assert.deepEqual(b, ["web", "desktop"]);
  assert.deepEqual(toggleChoice(b, "web", true), ["desktop"]);
  assert.equal(questionsComplete(qs, [a]), false);
  assert.equal(questionsComplete(qs, [a, b]), true);
  assert.deepEqual(questionReply(qs, [a, b]), { decision: "answer", answers: { "言語は?": ["Go"], "対象は?": ["web", "desktop"] } });
});

test("種類: type と道具の名前で分ける", () => {
  assert.equal(askKindOf({ type: "permission", toolName: "Bash" }), "permission");
  assert.equal(askKindOf({ type: "question", toolName: "AskUserQuestion" }), "question");
  assert.equal(askKindOf({ type: "permission", toolName: "ExitPlanMode" }), "plan");
  assert.equal(askKindOf({ type: "plan", toolName: "ExitPlanMode" }), "plan");
});

test("center の関門の文（今後も許可は出さない = gate が在る）", () => {
  assert.deepEqual(gateOf({ toolName: "center:trust_folder", input: { path: "/w/p", kind: "cwd", agent: "claude" } }), {
    kind: "trust", title: "このフォルダを信頼するか: /w/p", allowLabel: "信頼する", denyLabel: "やめる",
  });
  assert.deepEqual(gateOf({ toolName: "center:session_owner", input: { sessionId: "x", agent: "claude" } }), {
    kind: "owner", title: "別の account の会話。続けるか", allowLabel: "続ける", denyLabel: "やめる",
  });
  assert.equal(gateOf({ toolName: "Bash", input: {} }), null);
});

test("確定の表示: 誰が・何を", () => {
  assert.equal(resolvedLineOf({ decision: "allow", by: { kind: "desktop" } }), "desktop が 許可");
  assert.equal(resolvedLineOf({ decision: "deny", by: { kind: "web" } }), "web が 拒否");
  assert.equal(resolvedLineOf({ decision: "answered", by: { kind: "web" } }, "question"), "web が 回答");
  assert.equal(resolvedLineOf({ decision: "cancelled", by: { kind: "claude" } }), "claude が 取り消し");
  assert.equal(resolvedLineOf({ decision: "allow", by: { kind: "web" } }, "plan"), "web が 承認");
  assert.equal(resolvedLineOf({ decision: "deny", by: { kind: "desktop" } }, "plan"), "desktop が 差し戻し");
  assert.equal(conflictLineOf({ decision: "allow", by: { kind: "desktop" } }), "先に desktop が 許可 と答えた");
});

test("rowsOf: ask と ask_resolved を 1 行に（key は a:<askId> で確定しても変わらない）", () => {
  const before = rowsOf([ask(1, "k1")]);
  assert.equal(before.length, 1);
  assert.equal(before[0]!.key, "a:k1");
  const after = rowsOf([ask(1, "k1"), resolved(2, "k1", "allow")]);
  assert.equal(after.length, 1);
  assert.equal(after[0]!.key, "a:k1");
  assert.equal(after[0]!.type === "ask" && after[0]!.resolved?.decision, "allow");
  // ask が頁の外の ask_resolved は event の行
  const orphan = rowsOf([resolved(5, "zz", "deny")]);
  assert.equal(orphan[0]!.type, "event");
});

test("rowsOf: pendingAsks と event の ask が重ならない", () => {
  const pend = { ...(ask(0, "k1") as AskEvent) };
  const pend2 = { ...(ask(0, "k2") as AskEvent) };
  const rows = rowsOf([ask(1, "k1")], undefined, null, [pend, pend2]);
  assert.deepEqual(rows.map((r) => r.key), ["a:k1", "a:k2"]);
  // event の ask が来ても key は同じ
  const rows2 = rowsOf([ask(1, "k1"), ask(2, "k2")], undefined, null, [pend, pend2]);
  assert.deepEqual(rows2.map((r) => r.key), ["a:k1", "a:k2"]);
  // 確定済み（ask は頁の外）の pending は出さない
  const rows3 = rowsOf([resolved(3, "k2", "allow")], undefined, null, [pend2]);
  assert.deepEqual(rows3.map((r) => r.type), ["event"]);
});

function fake(pending: PendingAsk[], answer: AnswerAskResult) {
  const calls: { askId: string; reply: AskReply }[] = [];
  let onItem: ((i: ConversationLiveItem) => void) | null = null;
  const api: ConversationApi = {
    async page() {
      return { events: [ask(1, "k1")], oldestSeq: 1, headSeq: 1, epoch: "e1", hasOlder: false, truncatedBefore: false, partial: [] };
    },
    subscribe(_s, _v, h) { onItem = h.onItem; return () => {}; },
    async sendMessage() { return "ok"; },
    async interrupt() { return true; },
    async answerAsk(_s, askId, reply) { calls.push({ askId, reply }); return answer; },
    async pendingAsks() { return pending; },
  };
  return { api, calls, push: (e: ConversationLiveItem) => onItem?.(e) };
}

test("store: 開くと pendingAsks を引き、event の ask と重ならない行になる", async () => {
  const p = (askId: string): PendingAsk => ({ askId, type: "permission", toolName: "Bash", input: {}, at: 9 });
  const f = fake([p("k1"), p("k2")], { result: "ok" });
  const store = createConversationStore(f.api);
  await store.open("s");
  const s = store.get("s")!;
  assert.deepEqual(s.pendingAsks.map((a) => a.askId), ["k1", "k2"]);
  assert.deepEqual(rowsOf(s.events, s.partials, null, s.pendingAsks).map((r) => r.key), ["a:k1", "a:k2"]);
  f.push(ask(2, "k2"));
  f.push(resolved(3, "k2", "deny", { kind: "desktop" }));
  const rows = rowsOf(s.events, s.partials, null, s.pendingAsks);
  assert.deepEqual(rows.map((r) => r.key), ["a:k1", "a:k2"]);
  const r2 = rows[1]!;
  assert.ok(r2.type === "ask" && r2.resolved && resolvedLineOf(r2.resolved) === "desktop が 拒否");
});

test("store: 答える。already_resolved なら先に答えた方を覚える", async () => {
  const f = fake([], { result: "already_resolved", decision: "allow", by: { kind: "desktop" } });
  const store = createConversationStore(f.api);
  await store.open("s");
  const r = await store.answerAsk("s", "k1", permissionReply("always"));
  assert.equal(r.result, "already_resolved");
  assert.deepEqual(f.calls, [{ askId: "k1", reply: { decision: "allow", remember: true } }]);
  const c = store.get("s")!.askConflicts.get("k1")!;
  assert.equal(conflictLineOf(c), "先に desktop が 許可 と答えた");
});

test("api: pendingAsks の data を ask の形に広げる（fromGql と同じ頭）", () => {
  // fromGql の ask は data を頭に広げる（pendingAsks の data も同じ AskBody の形）
  const e = fromGql({ kind: "ask", seq: 3, at: 3, sessionId: "s", data: { askId: "k", type: "plan", toolName: "ExitPlanMode", input: { plan: "# p" } } });
  assert.equal(e.kind === "ask" && askKindOf(e), "plan");
});

test("R36 low7 ok で送れた後は ask_resolved が届くまで釦を押せない。断られた・在らない時は押し直せる", async () => {
  const { askBusyOf, awaitsResolvedAfter } = await import("../composables/conversationAsk");
  assert.equal(awaitsResolvedAfter("ok"), true);
  assert.equal(awaitsResolvedAfter("invalid"), false);
  assert.equal(awaitsResolvedAfter("unknown"), false);
  assert.equal(askBusyOf({ sending: false, awaiting: true, done: false }), true);
  assert.equal(askBusyOf({ sending: true, awaiting: false, done: false }), true);
  assert.equal(askBusyOf({ sending: false, awaiting: false, done: true }), true);
  assert.equal(askBusyOf({ sending: false, awaiting: false, done: false }), false);
});

test("askInputSummaryOf: command が上限を超えたら 残り文字数つきの印が付く", () => {
  assert.equal(askInputSummaryOf({ command: "a".repeat(250) }, 200), `${"a".repeat(200)}…（残り 50 文字）`);
});
test("askInputSummaryOf: 既定の上限は 20000、収まれば印なし", () => {
  assert.equal(askInputSummaryOf({ command: "b".repeat(5000) }), "b".repeat(5000));
  assert.match(askInputSummaryOf({ command: "b".repeat(20005) }), /（残り 5 文字）$/);
});
test("askInputSummaryOf: 他の入力の切りにも印", () => {
  assert.match(askInputSummaryOf({ x: "c".repeat(300) }, 50), /…（残り \d+ 文字）$/);
});

import { isTempChatFrom, sendToMainLineOf, sendToMainStateOf, sendToMainTextOf, stripTempPrefix } from "../composables/conversationAsk";

test("send_to_main: 種類・全文・card の 5 つの状態", () => {
  assert.equal(askKindOf({ type: "send_to_main" as never, toolName: "send_to_main" }), "send_to_main");
  assert.equal(sendToMainTextOf({ text: "a\nb" }), "a\nb");
  assert.equal(sendToMainTextOf(null), "");
  assert.equal(sendToMainStateOf({}), "pending");
  assert.equal(sendToMainStateOf({ decision: "allow" }), "sent");
  assert.equal(sendToMainStateOf({ decision: "allow", queued: true }), "queued");
  assert.equal(sendToMainStateOf({ decision: "deny" }), "declined");
  assert.equal(sendToMainStateOf({ decision: "cancelled" }), "failed");
  assert.equal(sendToMainLineOf("pending"), "");
  assert.equal(sendToMainLineOf("sent"), "main に送りました");
  assert.equal(sendToMainLineOf("queued"), "main の順番待ちに入れました");
  assert.equal(sendToMainLineOf("declined"), "送りませんでした");
  assert.equal(sendToMainLineOf("failed", "main が止まっている"), "送れませんでした: main が止まっている");
  assert.match(sendToMainLineOf("failed"), /期限切れ/);
});

test("一時チャットから: 印と本文の頭の除去", () => {
  assert.equal(isTempChatFrom({ kind: "temp-chat" }), true);
  assert.equal(isTempChatFrom({ kind: "web" }), false);
  assert.equal(stripTempPrefix("[一時チャットより]\n本文"), "本文");
  assert.equal(stripTempPrefix("本文 [一時チャットより]"), "本文 [一時チャットより]");
});

test("知らない type の ask は permission の形に落ちる（古い画面が壊れない）", () => {
  assert.equal(askKindOf({ type: "future_kind" as never, toolName: "x" }), "permission");
});

import { M_ANSWER_ASK } from "../api/conversation";

test("send_to_main: 答えの query は queued を受ける。決まった後の印は queued が true の時だけ「順番待ち」", () => {
  assert.match(M_ANSWER_ASK, /\bqueued\b/);
  assert.equal(sendToMainStateOf({ decision: "allow", queued: false }), "sent");
  assert.equal(sendToMainStateOf({ decision: "allow", queued: true }), "queued");
  assert.equal(sendToMainStateOf({ decision: "deny", queued: true }), "declined");
});
