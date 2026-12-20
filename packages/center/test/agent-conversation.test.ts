/**
 * 共通の会話の supervisor（src/conversation/agent-conversation.ts）の test。偽の plugin（test/helpers/fake-agent-plugin.ts）だけを使う。
 * 今の 3 つの supervisor の test から、同じ題・同じ期待で移した物と、plugin の違い（busy の定め方）を見る物。移せなかった物は末尾に一覧。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createAgentConversation, approvalBridge, type AgentConversationOptions } from "../src/conversation/agent-conversation.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { fakePlugin, type BusyStyle, type FakeOptions } from "./helpers/fake-agent-plugin.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-agent-conv-"));
const convs: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of convs) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};

let n = 0;
function setup(fake: FakeOptions = {}, extra: Partial<AgentConversationOptions> = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const states: SupervisorState[] = [];
  const ids: string[] = [];
  const f = fakePlugin(fake);
  const mk = (more: Partial<AgentConversationOptions> = {}) => {
    const s = createAgentConversation({
      session: "sess", guard, hub, budget, agent: f.agent,
      request: { cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" } },
      onStateChange: (st) => states.push(st),
      onSessionId: (id) => ids.push(id),
      ...extra, ...more,
    });
    convs.push(s);
    return s;
  };
  const events = () => hub.page("sess", { latest: true }, 200).events;
  const kinds = () => events().map((e) => e.kind);
  return { guard, budget, hub, states, ids, mk, f, kinds, events, lockPath: lockFileIn(join(base, "sess")) };
}

test("起動 → initialize → ready → 最初の発言が送られ応答が hub に入る", async () => {
  const t = setup({}, { firstMessage: { text: "hello" } });
  const s = t.mk();
  assert.deepEqual(await s.start(), { ok: true });
  assert.equal(s.sessionId, "s1");
  await until(() => t.kinds().includes("turn_end") && s.state === "ready");
  const k = t.kinds();
  assert.ok(k.indexOf("user_message") < k.indexOf("assistant_block"));
  assert.deepEqual(t.states.slice(0, 3), ["ready", "busy", "ready"]);
  assert.ok(s.capabilities?.resume);
  await s.stop();
});

test("発言 → 応答の event が hub に入り、user_message は center が 1 つだけ作る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  assert.equal(s.send("q1", { kind: "web", id: "c1" }), true);
  await until(() => t.kinds().includes("turn_end"));
  const um = t.events().filter((e) => e.kind === "user_message");
  assert.equal(um.length, 1);
  assert.equal((um[0] as { text: string }).text, "q1");
  assert.ok(t.kinds().includes("assistant_block"));
  assert.equal((await s.interrupt()).ok, true);
  assert.equal(t.f.log.interrupts, 1);
  await s.stop();
});

test("落ちたら --resume <id> で 1 回起こし直し、divider(restart) が入る", async () => {
  const t = setup();
  const restarts: unknown[] = [];
  const s = t.mk({ onRestart: (i) => restarts.push(i) });
  await s.start();
  const pid1 = s.pid;
  s.send("crash");
  await until(() => s.restarts === 1 && s.state === "ready");
  assert.notEqual(s.pid, pid1);
  assert.deepEqual(restarts, [{ attempt: 1, sessionId: "s1" }]);
  assert.ok(t.events().some((e) => e.kind === "divider" && (e as { reason: string }).reason === "restart"));
  s.send("again");
  await until(() => t.kinds().filter((k) => k === "turn_end").length >= 1);
  assert.equal(s.sessionId, "s1");
  await s.stop();
});

test("起こし直しの後にも落ちたら failed と notice、lock が外れる", async () => {
  const t = setup({ failAfterRestart: true });
  const s = t.mk();
  await s.start();
  s.send("crash");
  await until(() => s.state === "failed");
  assert.equal(s.restarts, 1);
  assert.ok(t.events().some((e) => e.kind === "notice" && (e as { level: string }).level === "error"));
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(t.budget.state("sess"), "stopped");
});

test("/clear で session_id が替わると新しい id を覚えて知らせる", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  s.send("/clear");
  await until(() => s.sessionId === "s-clear");
  assert.deepEqual(t.ids.slice(-1), ["s-clear"]);
  assert.equal(t.guard.readLock("sess")?.sessionId, "s-clear");
  assert.equal(t.kinds().includes("provider_session" as never), false, "provider_session は hub に入れない");
  await s.stop();
});

test("stop で lock が外れ stopped。2 回目の start は guard で断られる", async () => {
  const t = setup();
  const s1 = t.mk();
  await s1.start();
  assert.ok(existsSync(t.lockPath));
  const r = await t.mk().start();
  assert.equal(r.ok, false);
  assert.equal((r as { reason: string }).reason, "running");
  await s1.stop();
  assert.equal(s1.state, "stopped");
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(s1.send("x"), false);
});

test("can_use_tool は handler が無ければ deny で返す", async () => {
  const d = await approvalBridge(undefined)({ askId: "a", toolName: "Bash", input: {}, mode: "interactive", signal: new AbortController().signal });
  assert.deepEqual(d, { decision: "deny", reason: "no ask broker" });
});

test("preflight が拒めば process を起こさず stopped", async () => {
  const t = setup({}, { preflight: async () => ({ ok: false, reason: "untrusted" }) });
  const s = t.mk();
  const r = await s.start();
  assert.deepEqual(r, { ok: false, reason: "gate", message: "untrusted" });
  assert.equal(s.state, "stopped");
  assert.equal(t.f.log.requests.length, 0);
  assert.equal(existsSync(t.lockPath), false);
});

test("resumeSessionId なら resumeRef で始める。stop で lock が外れ stopped", async () => {
  const t = setup();
  const s = t.mk({ request: { cwd: process.cwd(), profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, resumeRef: "old-1" } });
  assert.equal(s.sessionId, "old-1");
  await s.start();
  assert.equal(t.f.log.requests[0].resumeRef, "old-1");
  assert.equal(t.f.log.requests[0].mode, "interactive");
  await s.stop();
  assert.equal(s.state, "stopped");
  assert.equal(existsSync(t.lockPath), false);
});

test("interrupt は plugin の interrupt を呼び、turn_end interrupted で ready に戻る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  assert.equal((await s.interrupt()).ok, true);
  await until(() => t.events().some((e) => e.kind === "turn_end" && (e as { result: string }).result === "interrupted") && s.state === "ready");
  await s.stop();
});

test("run 中の発言は queued", async () => {
  const t = setup({ holdReady: false });
  const s = t.mk();
  await s.start();
  t.f.emit({ kind: "status", state: "running" });
  await until(() => s.state === "busy");
  s.send("second");
  const um = t.events().filter((e) => e.kind === "user_message") as { queued: boolean }[];
  assert.equal(um.at(-1)?.queued, true);
  await s.stop();
});

test("許可の要る道具は broker の ask になり、allow / deny が plugin に返る（remember・updatedInput を落とさない）", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  s.send("ask");
  await until(() => broker.pending().length === 1);
  const a = broker.pending()[0];
  assert.equal(a.toolName, "Bash");
  assert.deepEqual(broker.answer(a.askId, { decision: "allow", remember: true, updatedInput: { command: "ls -la" } }, { kind: "web" }), { ok: true, decision: "allow" });
  await until(() => t.f.log.decisions.length === 1);
  assert.deepEqual(t.f.log.decisions[0], { decision: "allow", remember: true, updatedInput: { command: "ls -la" } });
  s.send("ask");
  await until(() => broker.pending().length === 1);
  broker.answer(broker.pending()[0].askId, { decision: "deny", message: "no" }, { kind: "web" });
  await until(() => t.f.log.decisions.length === 2);
  assert.deepEqual(t.f.log.decisions[1], { decision: "deny", reason: "no" });
  await s.stop();
});

test("core 互換: 通常承認（同値の入力）は updatedInput を付けない", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  s.send("ask");
  await until(() => broker.pending().length === 1);
  broker.answer(broker.pending()[0].askId, { decision: "allow" }, { kind: "web" });
  await until(() => t.f.log.decisions.length === 1);
  assert.deepEqual(t.f.log.decisions[0], { decision: "allow" });
  await s.stop();
});

test("AskUserQuestion の答え（answers）は配列のまま plugin に返る", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  s.send("ask-q");
  await until(() => broker.pending().length === 1);
  broker.answer(broker.pending()[0].askId, { decision: "answer", answers: { "Which?": ["A", "B"] } }, { kind: "web" });
  await until(() => t.f.log.decisions.length === 1);
  assert.deepEqual(t.f.log.decisions[0], { decision: "answer", answers: { "Which?": ["A", "B"] } });
  await s.stop();
});

test("stop で未返答の問いは cancelled で解ける（deny が plugin に返る）", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  s.send("ask");
  await until(() => broker.pending().length === 1);
  await s.stop();
  assert.equal(broker.pending().length, 0);
  await until(() => t.f.log.decisions.length === 1);
  assert.equal(t.f.log.decisions[0].decision, "deny");
});

test("setModel・setPermissionMode は plugin の操作に届き、未対応は unsupported で返る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  assert.equal((await s.setModel("m2")).ok, true);
  assert.equal((await s.setPermissionMode("acceptEdits")).ok, true);
  assert.deepEqual([t.f.log.models, t.f.log.modes], [["m2"], ["acceptEdits"]]);
  await s.stop();
  const u = setup({ caps: { setPermissionMode: false, setModel: false } });
  const s2 = u.mk();
  await s2.start();
  assert.deepEqual(await s2.setPermissionMode("plan"), { ok: false, kind: "unsupported", subtype: "set_permission_mode", message: "setPermissionMode" });
  assert.equal((await s2.setModel("m")).ok, false);
  await s2.stop();
});

test("B12 lock: 最初の発言を送るまで inputLocked、送ったら解ける", async () => {
  const t = setup({ holdReady: true }, { firstMessage: { text: "go" } });
  const sent: boolean[] = [];
  const s = t.mk({ onFirstMessage: (x) => sent.push(x) });
  const p = s.start();
  await until(() => t.f.log.requests.length === 1);
  assert.equal(s.inputLocked, true);
  t.f.emit({ kind: "status", state: "idle" });
  await p;
  assert.equal(s.inputLocked, true, "ready だけでは解けない（最初の turn の始まりまで）");
  t.f.emit({ kind: "status", state: "running" });
  await until(() => !s.inputLocked);
  assert.deepEqual(sent, [true]);
  await s.stop();
});

test("B12 lock: 最初の発言が無ければ ready で解ける。止めたら onFirstMessage は false で 1 回", async () => {
  const t = setup();
  const s = t.mk();
  assert.equal(s.inputLocked, true);
  await s.start();
  assert.equal(s.inputLocked, false);
  await s.stop();
  const t2 = setup({ holdReady: true }, { firstMessage: { text: "go" } });
  const sent: boolean[] = [];
  const s2 = t2.mk({ onFirstMessage: (x) => sent.push(x) });
  const p = s2.start();
  await until(() => t2.f.log.requests.length === 1);
  await s2.stop();
  await p;
  assert.deepEqual(sent, [false]);
  assert.equal(s2.inputLocked, false);
});

test("起動の失敗: plugin が ready の前に error で終われば failed（initialize）と notice、lock が外れる", async () => {
  const t = setup({ failStart: true });
  const s = t.mk();
  const r = await s.start();
  assert.equal(r.ok, false);
  assert.equal(s.state, "failed");
  assert.ok(t.events().some((e) => e.kind === "notice"));
  assert.equal(existsSync(t.lockPath), false);
});

for (const style of ["output", "turn", "run"] as BusyStyle[]) {
  test(`状態は plugin の status event に従う（busy の定め方: ${style}）。plugin が自分で始めた turn も busy になる`, async () => {
    const t = setup({ style });
    const s = t.mk();
    await s.start();
    t.f.emit({ kind: "assistant_block", messageId: "x", index: 0, block: "text", text: "self" });
    assert.equal(s.state, "ready", "event の中身から busy を推測しない");
    t.f.emit({ kind: "status", state: "running" });
    await until(() => s.state === "busy");
    t.f.emit({ kind: "status", state: "waiting_ask" });
    assert.equal(s.state, "busy");
    t.f.emit({ kind: "status", state: "idle" });
    await until(() => s.state === "ready");
    s.send("q");
    await until(() => t.kinds().includes("turn_end") && s.state === "ready");
    assert.deepEqual(t.states.filter((x, i, a) => x !== a[i - 1]).slice(0, 4), ["ready", "busy", "ready", "busy"]);
    await s.stop();
  });
}

test("添付は path・image つきで plugin に渡り、user_message の event には ref だけが入る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  s.send("see", { kind: "web" }, [{ ref: { id: "a1", name: "x.png" }, path: "/w/x.png", image: { mediaType: "image/png", data: "AAAA" } }, { ref: { id: "a2" }, path: "/w/y.txt" }]);
  await until(() => t.f.log.sends.length === 1);
  assert.deepEqual(t.f.log.sends[0].attachments, [{ ref: { id: "a1", name: "x.png" }, path: "/w/x.png", image: true }, { ref: { id: "a2" }, path: "/w/y.txt", image: false }]);
  const um = t.events().find((e) => e.kind === "user_message") as { attachments?: unknown[] };
  assert.deepEqual(um.attachments, [{ id: "a1", name: "x.png" }, { id: "a2" }]);
  await s.stop();
});

/**
 * 移せなかった case（理由）:
 * - claude: stream の行の解釈（assistant の出力・init・requesting・command_lifecycle で busy にする判定、seenMessageIds、subagent の行）…plugin の中（今は status event に従う）。
 * - claude: initialize の capabilities（commands・features）…画面は使っていない（supervisor.capabilities は外へ出ているだけ）。契約の HandleCapabilities に置き換え。
 * - claude: context-poll（get_context_usage）…plugin の中で context event を出す。
 * - codex: thread/start・thread/resume の引数・turn/steer の expectedTurnId・writableRoots・networkAccess・PERMISSION_MODE_TO_CODEX の写し・resume の答えより先の知らせの保留・前の会話の取り込み…plugin（ext.codex）の test に移す。
 * - jai: MCP の stdio 抽出と env 展開・query.ready・event の形の検査・run.started の時間切れ（turn_start_timeout）・auto の許可（JAI_AUTO_ALLOW_MODES）・子の出力を読めない時の failed…plugin の中。
 * - 眠る・model の起こし直し（session-model-restart）・interrupted-turn の E3（hub の stoppedBusy）…sessions・hub の層で、supervisor の差し替え後に sessions の test として通す。
 * - B12 の sessions 側（conversationInputLocked）…sessions の層。ここでは inputLocked の動きだけ移した。
 */
