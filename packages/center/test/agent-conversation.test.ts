/**
 * 共通の会話の supervisor（src/conversation/agent-conversation.ts）の test。偽の plugin（test/helpers/fake-agent-plugin.ts）を registry（契約の包み）経由で使う。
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
import { createRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { dummyManifest, testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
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
  // 全 case は registry（guardInstance の包み）を通した handle で流す。包みなしの形は無い。
  const reg = createRegistry([{ manifest: dummyManifest("fake", "cli"), create: (deps) => f.agent(deps.approval) }]);
  const wrapped = (approval: Parameters<typeof f.agent>[0]) => reg.create("fake", { ...testDeps(), approval });
  const mk = (more: Partial<AgentConversationOptions> = {}) => {
    const s = createAgentConversation({
      session: "sess", guard, hub, budget, agent: wrapped,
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
  assert.equal(await s.send("q1", { kind: "web", id: "c1" }), true);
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
  await s.send("crash");
  await until(() => s.restarts === 1 && s.state === "ready");
  assert.notEqual(s.pid, pid1);
  assert.equal((JSON.parse(readFileSync(t.lockPath, "utf8")) as { pid: number }).pid, s.pid, "起こし直した子の pid が lock に入る");
  assert.deepEqual(restarts, [{ attempt: 1, sessionId: "s1" }]);
  assert.ok(t.events().some((e) => e.kind === "divider" && (e as { reason: string }).reason === "restart"));
  await s.send("again");
  await until(() => t.kinds().filter((k) => k === "turn_end").length >= 1);
  assert.equal(s.sessionId, "s1");
  await s.stop();
});

test("起こし直しの後にも落ちたら failed と notice、lock が外れる", async () => {
  const t = setup({ failAfterRestart: true });
  const s = t.mk();
  await s.start();
  await s.send("crash");
  await until(() => s.state === "failed");
  assert.equal(s.restarts, 1);
  assert.ok(t.events().some((e) => e.kind === "notice" && (e as { level: string }).level === "error"));
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(t.budget.state("sess"), "stopped");
  assert.equal(s.pid, undefined, "子が終わった後は古い pid を返さない");
});

test("/clear で session_id が替わると新しい id を覚えて知らせる", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  await s.send("/clear");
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
  assert.equal(await s1.send("x"), false);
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
  await s.send("second");
  const um = t.events().filter((e) => e.kind === "user_message") as { queued: boolean }[];
  assert.equal(um.at(-1)?.queued, true);
  await s.stop();
});

test("許可の要る道具は broker の ask になり、allow / deny が plugin に返る（remember・updatedInput を落とさない）", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  await s.send("ask");
  await until(() => broker.pending().length === 1);
  const a = broker.pending()[0];
  assert.equal(a.toolName, "Bash");
  assert.deepEqual(broker.answer(a.askId, { decision: "allow", remember: true, updatedInput: { command: "ls -la" } }, { kind: "web" }), { ok: true, decision: "allow" });
  await until(() => t.f.log.decisions.length === 1);
  assert.deepEqual(t.f.log.decisions[0], { decision: "allow", remember: true, updatedInput: { command: "ls -la" } });
  await s.send("ask");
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
  await s.send("ask");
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
  await s.send("ask-q");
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
  await s.send("ask");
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
  assert.equal(s.inputLocked, false, "最初の発言の受け取り（accepted）で解ける。busy では決めない");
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
    await s.send("q");
    await until(() => t.kinds().includes("turn_end") && s.state === "ready");
    assert.deepEqual(t.states.filter((x, i, a) => x !== a[i - 1]).slice(0, 4), ["ready", "busy", "ready", "busy"]);
    await s.stop();
  });
}

test("添付は path・image つきで plugin に渡り、user_message の event には ref だけが入る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  await s.send("see", { kind: "web" }, [{ ref: { id: "a1", name: "x.png" }, path: "/w/x.png", image: { mediaType: "image/png", data: "AAAA" } }, { ref: { id: "a2" }, path: "/w/y.txt" }]);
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

// ---- 生き残った mutation を落とす test（AP8-3 B9）----
import { readFileSync } from "node:fs";

const sentLines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

test("B9 finishRun: plugin の終了で待っている問いが cancelAll される", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  await s.send("ask");
  await until(() => broker.pending().length === 1);
  t.f.emit({ kind: "run_end", result: { outcome: "cancelled" } });
  await until(() => s.state === "stopped");
  assert.equal(broker.pending().length, 0);
});

test("B9 起こし直し: 途中の turn に interrupted が 1 回足され、起動が starting → ready と通る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  await s.send("crash");
  await until(() => s.state === "ready" && s.restarts === 1);
  const ends = t.events().filter((e) => e.kind === "turn_end");
  assert.equal(ends.length, 1);
  assert.equal((ends[0] as { result: string }).result, "interrupted");
  assert.deepEqual(t.states.slice(-3), ["busy", "starting", "ready"]);
  await s.stop();
});

test("B9 sent-log: 送信と最初の発言が ref つきで残り、送れなかった発言は残らない", async () => {
  const dir = join(ROOT, "sent1");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const sentLog = join(dir, "sent.jsonl");
  const t = setup({ ref: { uuid: "u-1" } }, { sentLog, firstMessage: { text: "first" } });
  const s = t.mk();
  await s.start();
  assert.equal(await s.send("second"), true);
  const rows = sentLines(sentLog);
  assert.deepEqual(rows.map((r) => r.text), ["first", "second"]);
  assert.equal(rows[1].uuid, "u-1");
  assert.equal(rows[0].sid, "s1");
  await s.stop();
  const dir2 = join(ROOT, "sent2");
  mkdirSync(dir2, { recursive: true });
  const bad = join(dir2, "sent.jsonl");
  const t2 = setup({ rejectSend: true }, { sentLog: bad });
  const s2 = t2.mk();
  await s2.start();
  assert.equal(await s2.send("nope"), false);
  assert.equal(existsSync(bad), false, "送れなかった発言は sent-log に残さない");
  await s2.stop();
});

test("B9 送信の失敗: accepted:false も例外も send_failed の notice になり、busy のまま残らない", async () => {
  for (const o of [{ rejectSend: true }, { throwSend: true }]) {
    const t = setup(o);
    const s = t.mk();
    await s.start();
    assert.equal(await s.send("x"), false);
    const n = t.events().filter((e) => e.kind === "notice") as unknown as { code: string }[];
    assert.deepEqual(n.map((x) => x.code), ["send_failed"]);
    assert.equal(s.state, "ready");
    await s.stop();
  }
});

test("B9 stop: plugin の signal（runAbort）と preflight の signal（gateAbort）が abort される", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  assert.equal(t.f.log.signals[0].aborted, false);
  await s.stop();
  assert.equal(t.f.log.signals[0].aborted, true);
  let gate: AbortSignal | undefined;
  const t2 = setup({}, { preflight: (sig) => new Promise((r) => { gate = sig; sig.addEventListener("abort", () => r({ ok: true }), { once: true }); }) });
  const s2 = t2.mk();
  const p = s2.start();
  await until(() => gate !== undefined);
  await s2.stop();
  assert.equal(gate!.aborted, true);
  assert.deepEqual(await p, { ok: false, reason: "state" });
  assert.equal(t2.f.log.requests.length, 0, "preflight の後に stop されていたら plugin を起こさない");
  assert.equal(existsSync(t2.lockPath), false);
});

test("B9 start の budget: 起動で running、止めて stopped。起動失敗でも lock・budget・failed", async () => {
  const t = setup();
  const s = t.mk();
  const p = s.start();
  assert.equal(t.budget.state("sess"), "running");
  await p;
  assert.equal(t.budget.state("sess"), "running");
  await s.stop();
  assert.equal(t.budget.state("sess"), "stopped");
  const t2 = setup({ failStart: true });
  const s2 = t2.mk();
  assert.equal((await s2.start()).ok, false);
  assert.equal(s2.state, "failed");
  assert.equal(t2.budget.state("sess"), "stopped");
  assert.equal(existsSync(t2.lockPath), false);
  const codes = (t2.events().filter((e) => e.kind === "notice") as unknown as { code: string }[]).map((x) => x.code);
  assert.deepEqual(codes, ["initialize_failed"], "起動の失敗の notice は 1 件");
});

test("B9 onSpawn で pid が lock に attach される。pid が分かる前は attach しない（pid 0 を書かない）", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  const lock = JSON.parse(readFileSync(t.lockPath, "utf8")) as { pid: number | null; sessionId?: string | null };
  assert.equal(lock.pid, 1000);
  assert.equal(lock.sessionId, "s1");
  await s.stop();
  const t2 = setup({ noSpawn: true });
  const s2 = t2.mk();
  await s2.start();
  const lock2 = JSON.parse(readFileSync(t2.lockPath, "utf8")) as { pid: number | null };
  assert.ok(lock2.pid === null || lock2.pid === undefined, "pid が無ければ書かない");
  await s2.stop();
});

test("B9 waiting_ask は busy。plugin の自発の status running は cause: output を onStateChange へ渡す", async () => {
  const causes: Array<string | undefined> = [];
  const t = setup({}, { onStateChange: (_s, _p, c) => causes.push(c) });
  const s = t.mk();
  await s.start();
  t.f.emit({ kind: "status", state: "running", cause: "output" });
  await until(() => s.state === "busy");
  assert.equal(causes.at(-1), "output");
  t.f.emit({ kind: "status", state: "idle" });
  await until(() => s.state === "ready");
  t.f.emit({ kind: "status", state: "waiting_ask" });
  await until(() => s.state === "busy");
  await s.stop();
});

test("B9 stop: 待っている start は state で返り、最初の発言は hub にも sent-log にも出ない", async () => {
  const dir = join(ROOT, "sent3");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const sentLog = join(dir, "sent.jsonl");
  const t = setup({ holdReady: true }, { sentLog, firstMessage: { text: "go" } });
  const s = t.mk();
  const p = s.start();
  await until(() => t.f.log.requests.length === 1);
  await s.stop();
  assert.deepEqual(await p, { ok: false, reason: "state" });
  assert.ok(!t.kinds().includes("user_message"));
  assert.equal(existsSync(sentLog), false);
  assert.deepEqual(await s.start(), { ok: false, reason: "state" }, "stop の後の start は動き出さない");
  assert.equal(t.f.log.requests.length, 1);
});

test("B9 最初の発言: ready の後に user_message が 1 つ入り、受け取られて inputLocked が解け、plugin に 1 度だけ渡る", async () => {
  const t = setup({}, { firstMessage: { text: "hello", from: { kind: "web", id: "w" } } });
  const s = t.mk();
  await s.start();
  const um = t.events().filter((e) => e.kind === "user_message") as unknown as { text: string; from: { kind: string } }[];
  assert.equal(um.length, 1);
  assert.equal(um[0].from.kind, "web");
  assert.deepEqual(t.f.log.sends.map((x) => x.text), ["hello"]);
  assert.equal(t.f.log.requests[0].input.text, "", "start は発言を受けない");
  assert.equal(s.inputLocked, false);
  await s.stop();
});

test("B9 pump: plugin の stream が run_end 無しで終わったら failed と notice 1 件、開いた turn に interrupted", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  t.f.emit({ kind: "status", state: "running" });
  t.f.emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "x" });
  t.f.endStream();
  await until(() => s.state === "failed");
  assert.ok(t.kinds().includes("notice"));
  assert.equal((t.events().filter((e) => e.kind === "turn_end").at(-1) as unknown as { result: string }).result, "interrupted");
});

test("B9 予期しない run_end（止めていない）: interrupted を足し、notice を出し、error は failed・ok は stopped", async () => {
  for (const [outcome, want] of [["ok", "stopped"], ["error", "failed"]] as const) {
    const t = setup();
    const s = t.mk();
    await s.start();
    t.f.emit({ kind: "status", state: "running" });
    t.f.emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "x" });
    t.f.emit({ kind: "run_end", result: outcome === "ok" ? { outcome: "ok" } : { outcome: "error", error: { code: "crashed", message: "x" } } });
    await until(() => s.state === want);
    assert.equal((t.events().filter((e) => e.kind === "turn_end").at(-1) as unknown as { result: string }).result, "interrupted");
    assert.equal((t.events().filter((e) => e.kind === "notice") as unknown[]).length, 1);
  }
});

test("B9 stop: close が返らなくても上限の後に lock・budget・問いを片付けて返る", async () => {
  const t = setup({ closeHang: true }, { closeTimeoutMs: 50 });
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  await s.send("ask");
  await until(() => broker.pending().length === 1);
  await s.stop();
  assert.equal(s.state, "stopped");
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(t.budget.state("sess"), "stopped");
  assert.equal(broker.pending().length, 0);
});

test("B9 起動の待ちに上限がある: status が来ないと failed と initialize_failed 1 件", async () => {
  const t = setup({ holdReady: true }, { startTimeoutMs: 50 });
  const s = t.mk();
  const r = await s.start();
  assert.equal(r.ok, false);
  assert.equal(s.state, "failed");
  assert.equal((t.events().filter((e) => e.kind === "notice") as unknown[]).length, 1);
  assert.equal(existsSync(t.lockPath), false);
});

test("起動の上限を過ぎた時は、子が終わってから lock を外して返る（同じ会話の子が 2 つ動かない）。閉じる間に来た物は会話に足さない", async () => {
  const t = setup({ holdReady: true, closeHang: true }, { startTimeoutMs: 50, request: { cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, closeGraceMs: 300 } });
  const s = t.mk();
  const starting = s.start();
  await until(() => t.f.log.closes === 1);
  assert.equal(existsSync(t.lockPath), true, "子を閉じている間は lock を持つ");
  t.f.emit({ kind: "status", state: "idle" });
  t.f.emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "late" });
  const r = await starting;
  assert.deepEqual([r.ok, s.state, existsSync(t.lockPath)], [false, "failed", false]);
  assert.deepEqual(t.kinds(), ["notice"]);
});

test("B9 別の center の lock: guard が断れば起動せず stopped（plugin を起こさない）", async () => {
  const t = setup();
  const other = t.guard.claim("sess");
  assert.equal(other.ok, true);
  const s = t.mk();
  const r = await s.start();
  assert.equal(r.ok, false);
  assert.equal(s.state, "stopped");
  assert.equal(t.f.log.requests.length, 0);
  if (other.ok) other.release();
});

test("B9 callback の例外で会話を落とさない", async () => {
  const msgs: string[] = [];
  const t = setup({}, {
    log: (m) => msgs.push(m),
    onStateChange: () => { throw new Error("cb1"); }, onSessionId: () => { throw new Error("cb2"); }, onRestart: () => { throw new Error("cb3"); },
  });
  const s = t.mk();
  assert.equal((await s.start()).ok, true);
  await s.send("crash");
  await until(() => s.restarts === 1 && s.state === "ready");
  assert.ok(msgs.some((m) => m.includes("onRestart")) && msgs.some((m) => m.includes("onSessionId")) && msgs.some((m) => m.includes("onStateChange")));
  await s.stop();
});

test("B9 hub へ流す status は今と同じ（running と permissionMode つきだけ。idle・starting は流さない）。ask の id は plugin の askId のまま", async () => {
  const t = setup();
  const broker = createAskBroker({ session: "sess", hub: t.hub });
  const s = t.mk({ askBroker: broker });
  await s.start();
  await s.send("ask");
  await until(() => broker.pending().length === 1);
  assert.equal(broker.pending()[0].askId, "k1");
  const st = t.events().filter((e) => e.kind === "status") as unknown as { state: string }[];
  assert.ok(st.every((x) => x.state === "running"));
  await s.stop();
});

test("B9 attach の順: 会話の id が先でも pid が後でも、lock に pid と id の両方が入る", async () => {
  const t = setup({ spawnAfterSession: true });
  const s = t.mk();
  await s.start();
  await until(() => { try { return JSON.parse(readFileSync(t.lockPath, "utf8")).pid === 1000; } catch { return false; } });
  const lock = JSON.parse(readFileSync(t.lockPath, "utf8")) as { pid: number | null; sessionId?: string | null };
  assert.equal(lock.pid, 1000);
  assert.equal(lock.sessionId, "s1");
  await s.stop();
});

// ---- AP8-4: 渡せた(accepted)と始まった(started)・送る順・stop との競り合い ----
const userMsgs = (t: ReturnType<typeof setup>) => t.events().filter((e) => e.kind === "user_message") as unknown as { text: string }[];
const sentLogOf = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { text: string }) : []);

test("AP8-4 最初の発言が断られる: user_message も sent-log も残さず、結末は false、start は ok", async () => {
  const sentLog = join(ROOT, "sent-reject.jsonl");
  const results: boolean[] = [];
  const t = setup({ rejectSend: true }, { firstMessage: { text: "hi" }, sentLog, onFirstMessage: (x) => results.push(x) });
  const s = t.mk();
  assert.deepEqual(await s.start(), { ok: true });
  assert.deepEqual(results, [false]);
  assert.equal(userMsgs(t).length, 0);
  assert.equal(sentLogOf(sentLog).length, 0);
  assert.ok(t.events().some((e) => e.kind === "notice" && (e as { code?: string }).code === "send_failed"));
  assert.equal(s.inputLocked, false);
  await s.stop();
});

test("AP8-4 断られた発言は hub に残らない（2 回目以降）", async () => {
  const t = setup({ rejectSend: true });
  const s = t.mk();
  await s.start();
  assert.equal(await s.send("x"), false);
  assert.equal(userMsgs(t).length, 0);
  await s.stop();
});

test("AP8-4 started が無い = 渡せた時に始まった。started:late は待ってから結末 true", async () => {
  for (const [style, expect] of [[undefined, true], ["late", true], ["false", false]] as const) {
    const results: boolean[] = [];
    const t = setup({ started: style }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x) });
    const s = t.mk();
    assert.deepEqual(await s.start(), { ok: true });
    assert.equal(userMsgs(t).length, 1, "user_message は accepted の後に 1 回残る");
    await until(() => results.length === 1);
    assert.deepEqual(results, [expect], String(style));
    assert.equal(s.inputLocked, false);
    await s.stop();
  }
});

test("AP8-4 user_message はその発言の event より前に出る（sent-log も同じ順）", async () => {
  const sentLog = join(ROOT, "sent-order.jsonl");
  const t = setup({ holdSend: true }, { sentLog });
  const s = t.mk();
  await s.start();
  const p = s.send("one");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(userMsgs(t).length, 0, "返事の前は出さない");
  t.f.releaseSend();
  assert.equal(await p, true);
  await until(() => t.kinds().includes("turn_end"));
  const k = t.kinds();
  assert.ok(k.indexOf("user_message") < k.indexOf("assistant_block"));
  assert.deepEqual(sentLogOf(sentLog).map((x) => x.text), ["one"]);
  await s.stop();
});

test("AP8-4 ready の直後に stop: 最初の発言を送らない", async () => {
  const results: boolean[] = [];
  let conv: { stop(): Promise<void> } | undefined;
  const t = setup({}, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x), onStateChange: (st) => { if (st === "ready") void conv?.stop(); } });
  const s = t.mk();
  conv = s;
  await s.start();
  await s.stop();
  assert.equal(t.f.log.sends.length, 0);
  assert.equal(userMsgs(t).length, 0);
  assert.deepEqual(results, [false]);
});

test("AP8-4 stop の後に遅れて来た返事は sent-log・user_message・状態を変えない。start も返る", async () => {
  const sentLog = join(ROOT, "sent-late.jsonl");
  const results: boolean[] = [];
  const t = setup({ holdSend: true }, { sentLog, firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x) });
  const s = t.mk();
  const p = s.start();
  await until(() => t.f.log.sends.length === 1);
  await s.stop();
  assert.deepEqual(await p, { ok: true });
  t.f.releaseSend();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(userMsgs(t).length, 0);
  assert.equal(sentLogOf(sentLog).length, 0);
  assert.equal(s.state, "stopped");
  assert.deepEqual(results, [false]);
});

test("AP8-4 続けて 2 回送る: 前の返事を待たずに頼んだ順で plugin へ渡り、user_message・sent-log の順も同じ（記録は返事の後）", async () => {
  const sentLog = join(ROOT, "sent-two.jsonl");
  const t = setup({ holdSend: true }, { sentLog });
  const s = t.mk();
  await s.start();
  const a = s.send("A"), b = s.send("B");
  await new Promise((r) => setTimeout(r, 20));
  // 前の返事をここで待つと、相手が答えない間、後の発言と中断の順を plugin が決められず、中断も届かない
  assert.deepEqual(t.f.log.sends.map((x) => x.text), ["A", "B"]);
  assert.deepEqual(userMsgs(t).map((x) => x.text), [], "受け取られるまでは記録しない");
  t.f.releaseSend();
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.deepEqual(t.f.log.sends.map((x) => x.text), ["A", "B"]);
  assert.deepEqual(userMsgs(t).map((x) => x.text), ["A", "B"]);
  assert.deepEqual(sentLogOf(sentLog).map((x) => x.text), ["A", "B"]);
  await s.stop();
});

test("発言の返事が来ない間も、中断・モデル・権限の mode の変更はすぐ plugin へ渡る", async () => {
  const t = setup({ holdSend: true });
  const s = t.mk();
  await s.start();
  const a = s.send("A"), b = s.send("B");
  assert.equal((await s.interrupt()).ok, true);
  assert.equal((await s.setModel("m2")).ok, true);
  assert.equal((await s.setPermissionMode("plan")).ok, true);
  assert.deepEqual([t.f.log.sends.length, t.f.log.interrupts, t.f.log.models, t.f.log.modes], [2, 1, ["m2"], ["plan"]]);
  t.f.releaseSend();
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  await s.stop();
});

test("AP8-4 前の 1 つが詰まっても stop で全部が決着する", async () => {
  const t = setup({ holdSend: true });
  const s = t.mk();
  await s.start();
  const a = s.send("A"), b = s.send("B");
  await new Promise((r) => setTimeout(r, 10));
  await s.stop();
  assert.deepEqual(await Promise.all([a, b]), [false, false]);
  assert.equal(userMsgs(t).length, 0);
});

test("AP8-4 started を待つ間の stop で start が返り、結末は false", async () => {
  const results: boolean[] = [];
  const t = setup({ started: "hang" }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x) });
  const s = t.mk();
  assert.deepEqual(await s.start(), { ok: true }); // accepted で返る。started は外で待つ
  assert.equal(userMsgs(t).length, 1);
  assert.equal(s.inputLocked, true);
  assert.deepEqual(results, []);
  await s.stop();
  await until(() => results.length === 1);
  assert.deepEqual(results, [false]);
  assert.equal(s.inputLocked, false);
});

/** 期限内に決着しなければ assert で落とす（上限が外れた時に「終わらない」で検知しない） */
const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const to = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new assert.AssertionError({ message: `${what}: not settled within ${ms}ms` })), ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
};

test("AP8-4 started が決着しなくても上限で start が返り、結末は false", async () => {
  const results: boolean[] = [];
  const t = setup({ started: "hang" }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x), firstStartedCapMs: 50 });
  const s = t.mk();
  assert.deepEqual(await within(s.start(), 2000, "start"), { ok: true });
  assert.equal(s.inputLocked, true);
  await within(until(() => results.length === 1), 2000, "onFirstMessage");
  assert.deepEqual(results, [false]);
  assert.equal(s.inputLocked, false);
  await s.stop();
});

test("AP8-4 started を待つ間の crash で start が返り、結末は false", async () => {
  const results: boolean[] = [];
  const t = setup({ started: "hang" }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x) });
  const s = t.mk();
  assert.deepEqual(await s.start(), { ok: true });
  assert.equal(userMsgs(t).length, 1);
  t.f.emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "x" } } });
  await until(() => results.length === 1);
  assert.deepEqual(results, [false]);
  assert.equal(s.state, "failed");
});

test("AP8-4 spawn（plugin の start）が同期で投げた時は spawn_failed の notice 1 件・failed", async () => {
  const t = setup({ throwStart: true });
  const s = t.mk();
  const r = await s.start();
  assert.equal(r.ok, false);
  assert.equal((r as { reason: string }).reason, "spawn");
  assert.equal(t.events().filter((e) => (e as { code?: string }).code === "spawn_failed").length, 1);
  assert.equal(s.state, "failed");
});

/*
 * 移せなかった物の一覧（今の 3 つの supervisor の test のうち、共通の supervisor では同じ形で見られない物）:
 * - 実 process（fake-claude・fake-codex・JAI の子）の stdin・stdout の形に依る物（行の書き方・JSON-RPC の id・30 秒の run の始まりの待ち）。plugin の側（#5〜#7）の test で見る。
 * - 3 者それぞれの provider 固有の再開・resume の引数、codex の thread の復元。plugin の側。
 * - started の上限（JAI の 30 秒・turn_start_timeout の notice と status: idle）: plugin が持つ。ここでは started が false・決着しない・crash の時の Center の扱いだけ見る。
 */

// ---- AP8-5: start は accepted で返す・send 自体が返らない時の上限 ----
test("AP8-5 start は最初の発言の accepted で返り、started の待ちは外で続く（lock は started まで）", async () => {
  const results: boolean[] = [];
  const t = setup({ started: "late" }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x) });
  const s = t.mk();
  const t0 = Date.now();
  assert.deepEqual(await s.start(), { ok: true });
  assert.equal(s.inputLocked, true, "started の前は lock のまま");
  assert.deepEqual(results, []);
  await until(() => results.length === 1);
  assert.deepEqual(results, [true]);
  assert.equal(s.inputLocked, false);
  assert.ok(Date.now() - t0 >= 0);
  await s.stop();
});

test("AP8-5 最初の発言の send 自体が返らなくても、上限で渡せなかった結末になる", async () => {
  const results: boolean[] = [];
  const t = setup({ holdSend: true }, { firstMessage: { text: "hi" }, onFirstMessage: (x) => results.push(x), firstStartedCapMs: 50 });
  const s = t.mk();
  assert.deepEqual(await within(s.start(), 2000, "start"), { ok: true });
  assert.deepEqual(results, [false]);
  assert.equal(s.inputLocked, false);
  await s.stop();
});

// 1 つの失敗の notice は 1 件。本物の Claude・Codex・一時チャットの plugin での数と文は conversation-parity.test.ts の「N」の場面で見る
test("失敗が決まった後に止めた時（印あり）: plugin が知らせていなければ、失敗の理由を notice で 1 回だけ出す", async () => {
  const t = setup({ closeWithError: { decided: true } });
  const s = t.mk();
  await s.start();
  await s.stop();
  const notices = t.events().filter((e) => e.kind === "notice");
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.equal((notices[0] as { code: string; text: string }).code, "crashed");
  assert.match((notices[0] as { text: string }).text, /boom-decided/);
  assert.equal(s.state, "stopped");
});

test("plugin が失敗の理由を知らせていれば、止めた時も止めない時も同じ失敗を重ねて知らせない。別の error の notice は数えない", async () => {
  for (const stop of [true, false]) {
    const t = setup(stop ? { closeWithError: { decided: true } } : {});
    const s = t.mk();
    await s.start();
    t.f.emit({ kind: "notice", level: "error", code: "turn_start_failed", text: "発言の失敗" });
    t.f.emit({ kind: "notice", level: "error", code: "restart_failed", text: "起こし直しの失敗（理由）" });
    if (stop) await s.stop();
    else { t.f.emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "again" } } }); await until(() => s.state === "failed"); }
    assert.deepEqual(t.events().flatMap((e) => (e.kind === "notice" ? [e.text] : [])), ["発言の失敗", "起こし直しの失敗（理由）"]);
  }
  // 失敗を知らせていない plugin の、ほかの error の notice では黙らない
  const t = setup();
  const s = t.mk();
  await s.start();
  t.f.emit({ kind: "notice", level: "error", code: "turn_start_failed", text: "発言の失敗" });
  t.f.emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "理由" } } });
  await until(() => s.state === "failed");
  assert.deepEqual(t.events().flatMap((e) => (e.kind === "notice" ? [e.text] : [])), ["発言の失敗", "agent の process が止まりました（理由）"]);
});

test("利用者が止めた普通の時（印なし）は、失敗の notice を足さない（error の終端でも、表示は今のまま）", async () => {
  const t = setup({ closeWithError: { decided: false } });
  const s = t.mk();
  await s.start();
  await s.stop();
  assert.equal(t.events().filter((e) => e.kind === "notice").length, 0);
});

test("止めた後に実行の終了を確認できなかった時（error・stop_unconfirmed）: 失敗の notice を 1 回だけ出し、failed で終わる", async () => {
  const t = setup({ closeUnconfirmed: true });
  const s = t.mk();
  await s.start();
  await s.stop();
  const notices = t.events().filter((e) => e.kind === "notice");
  assert.equal(notices.length, 1, JSON.stringify(notices));
  assert.equal((notices[0] as { code: string }).code, "timed_out");
  assert.equal(s.state, "failed");
});

test("利用者が止めた普通の時（cancelled）は、notice を足さない", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  await s.stop();
  assert.equal(t.events().filter((e) => e.kind === "notice").length, 0);
});
