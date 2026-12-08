import assert from "node:assert/strict";
import { test } from "node:test";
import { createCodexEnqueueNotice } from "../src/agents/codex/notice.js";
import type { AgentHome, NoticeSession, SendPlan } from "../src/agents/types.js";
import type { SessionActivity } from "../src/session-activity.js";
import { createNoticeDelivery, MAX_RESENDS, RESEND_MARK } from "../src/notice-delivery.js";

const home: AgentHome = { id: "default", env: { CODEX_HOME: "/h" }, dir: "/h" };

function rig(o: { state: SessionActivity; firstTurnStarted?: boolean; afterAbort?: boolean; confirm?: boolean; refresh?: () => Promise<void>; draft?: boolean; ready?: boolean; idAfter?: string; onSleep?: () => void | Promise<void> }) {
  const v: { state: SessionActivity; draft: boolean; marked: number; id?: string } = { id: "c1", state: o.state, draft: o.draft ?? false, marked: 0 };
  const written: string[] = [];
  const queued: string[] = [];
  const calls = { refresh: 0 };
  const session: NoticeSession = {
    running: true,
    state: () => v.state,
    firstTurnStarted: o.firstTurnStarted ?? true,
    afterAbort: o.afterAbort ?? false,
    ...(o.ready !== undefined ? { ready: () => o.ready as boolean } : {}),
    ...(o.idAfter ? { awaitConversationId: async () => o.idAfter } : {}),
    hasDraft: () => v.draft,
    markDraft: () => void (v.marked++, (v.draft = true)),
    write: async (p: SendPlan) => void written.push(...p.steps.map((s) => s.bytes.toString())),
    refresh: async () => {
      calls.refresh++;
      await o.refresh?.();
    },
  };
  const notice = createCodexEnqueueNotice({
    runQueue: async (args) => (queued.push(args[args.length - 1]), { code: 0 }),
    confirm: async (i) => (o.confirm ?? true) && i.timeoutMs > 0,
    log: () => {},
    timeoutMs: 20,
    sleep: async () => void (await o.onSleep?.()),
  });
  return { v, written, queued, calls, run: (conversationId: string | undefined) => notice({ conversationId, text: "hi", home, session }) };
}

test("送る直前に状態を読み直す: 読み直しで許可待ちになったら端末に 1 byte も書かない（端末経路）", async () => {
  for (const o of [{ firstTurnStarted: false }, { afterAbort: true }]) {
    const r = rig({ state: "idle", ...o, refresh: async () => void (r.v.state = "needs-input") });
    const res = await r.run("c1");
    assert.equal(r.calls.refresh, 1);
    assert.equal(r.written.length, 0);
    assert.equal(res.queued, false, "どちらも入れない（端末に書かない・預かる）");
  }
});

test("状態不明: queue 経路でも端末に書かない（queue は端末に触れない）", async () => {
  const r = rig({ state: "unknown" });
  const res = await r.run("c1");
  assert.equal(r.written.length, 0);
  assert.ok(res.queued);
});

test("中断の後の待機中: 端末へ送り、記録で届いた事を確かめる。出なければ false（recheck も false）", async () => {
  const ok = rig({ state: "idle", afterAbort: true });
  const a = await ok.run("c1");
  assert.ok(a.queued);
  assert.equal(ok.written.length, 2);
  assert.equal(await a.delivered, true);
  const ng = rig({ state: "idle", afterAbort: true, confirm: false });
  const b = await ng.run("c1");
  assert.ok(b.queued);
  assert.equal(await b.delivered, false);
  assert.equal(await b.recheck(), false);
});

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** 届かない偽の列。sent = 入れた本文の並び。landed に本文が入ると、記録に出た事になる。 */
function lossy() {
  const sent: string[] = [];
  const landed = new Set<string>();
  const logs: string[] = [];
  const d = createNoticeDelivery({
    enqueue: async (_s, text) => (sent.push(text), { queued: true, delivered: Promise.resolve(landed.has(text)), recheck: async () => landed.has(text) }),
    log: (m) => logs.push(m),
    idleResendMs: 0, // 待ち時間そのものは 6 の test で確かめる
  });
  return { sent, landed, logs, d };
}

test("2: 最後の turn の開始より後に利用者が打っていたら端末に送らず預かる。次の turn が始まれば queue で入れる", async () => {
  const r = rig({ state: "idle", afterAbort: true, draft: true });
  const a = await r.run("c1");
  assert.deepEqual(a, { queued: false, reason: "user-draft" });
  assert.equal(r.written.length, 0);
  assert.equal(r.queued.length, 0);
  // 次の turn が始まった（中断の印と書きかけが消え、作業中）: 普段の列
  const r2 = rig({ state: "working", afterAbort: false, draft: false });
  const b = await r2.run("c1");
  assert.ok(b.queued);
  assert.equal(r2.queued.length, 1);
  assert.equal(r2.written.length, 0);
});

test("2: 端末の応答の列（自動応答）は書きかけに数えない。利用者の入力は数える", async () => {
  const { createCore } = await import("../src/core.js");
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  assert.equal(core.userInputCount("s"), 0);
  core.userInput("s", Buffer.from("\x1b[I")); // focus in
  core.userInput("s", Buffer.from("\x1b[12;40R")); // カーソル位置の返事
  assert.equal(core.userInputCount("s"), 0);
  core.userInput("s", Buffer.from("a"));
  assert.equal(core.userInputCount("s"), 1);
});

test("3: paste と Enter の間に、待機中でなくなった・利用者が打った時は Enter を送らず、書きかけとして扱う", async () => {
  for (const change of ["state", "typed"] as const) {
    const r: ReturnType<typeof rig> = rig({ state: "idle", afterAbort: true, onSleep: () => (change === "state" ? void (r.v.state = "working") : void (r.v.draft = true)) });
    const res = await r.run("c1");
    assert.deepEqual(res, { queued: false, reason: "changed-before-enter" });
    assert.equal(r.written.length, 1, "paste だけ");
    assert.ok(!r.written.includes("\r"), "Enter は送らない");
    assert.equal(r.v.marked, 1, "入力欄に残った文は書きかけ");
  }
  // 変わらなければ Enter も送る
  const ok = rig({ state: "idle", afterAbort: true });
  assert.ok((await ok.run("c1")).queued);
  assert.deepEqual(ok.written.slice(-1), ["\r"]);
});

test("4: 中断の印が残っている間、作業中・許可待ちは列に入れず預かる。印が消えれば普段の列（90 秒待たない）", async () => {
  for (const st of ["working", "needs-input"] as const) {
    const r = rig({ state: st, afterAbort: true });
    assert.equal((await r.run("c1")).queued, false);
    assert.equal(r.queued.length, 0);
    assert.equal(r.written.length, 0);
    const cleared = rig({ state: st, afterAbort: false });
    assert.ok((await cleared.run("c1")).queued);
    assert.equal(cleared.queued.length, 1);
    assert.equal(cleared.written.length, 0);
  }
});

test("5: 最初の turn の前（会話の id が無い）は、準備完了・待機中・書きかけ無しなら端末の道で送り、届いた事は id が分かってから確かめる。最初の turn の後で id が無い時は預かる", async () => {
  const r0 = rig({ state: "idle", firstTurnStarted: true });
  assert.deepEqual(await r0.run(undefined), { queued: false, reason: "conversation-unknown" });
  assert.equal(r0.written.length + r0.queued.length, 0);
  // 端末の道（paste → 見直し → Enter）。列は使わない
  const r = rig({ state: "idle", firstTurnStarted: false, ready: true, idAfter: "c1" });
  const res = await r.run(undefined);
  assert.ok(res.queued);
  assert.equal(r.written.length, 2);
  assert.equal(r.queued.length, 0);
  if (res.queued) assert.equal(await res.delivered, true, "id が分かってから記録で確かめる");
  // 準備完了でない・状態不明・許可待ち・書きかけ有りは 1 byte も書かない
  for (const o of [{ ready: false }, { state: "unknown" as SessionActivity }, { state: "needs-input" as SessionActivity }, { draft: true }]) {
    const x = rig({ state: "idle", firstTurnStarted: false, ready: true, ...o });
    const y = await x.run(undefined);
    assert.equal(y.queued, false);
    assert.equal(x.written.length, 0);
  }
});

test("4: 文字を足さない key（Esc・Ctrl-C・矢印・Enter だけ）は書きかけに数えない。文字・貼り付けは数える", async () => {
  const { createCore } = await import("../src/core.js");
  const core = createCore();
  core.register("s");
  core.attach("s", { input: () => {}, resize: () => {} } as never);
  for (const k of ["\x1b", "\x03", "\x1b[A", "\x1b[B", "\x1b[D", "\r", "\n", "\x1bOA", "\t"]) core.userInput("s", Buffer.from(k));
  assert.equal(core.userInputCount("s"), 0);
  core.userInput("s", Buffer.from("x"));
  assert.equal(core.userInputCount("s"), 1);
  core.userInput("s", Buffer.from("\x1b[200~pasted\x1b[201~"));
  assert.equal(core.userInputCount("s"), 2);
  core.userInput("s", Buffer.from("あ"));
  assert.equal(core.userInputCount("s"), 3);
});
