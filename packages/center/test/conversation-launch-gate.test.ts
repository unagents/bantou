/** B21: stream の process の起動前の関門（信頼・--add-dir・会話の持ち主） */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createClaudeTestConversation } from "./helpers/claude-conversation.js";
import { createTrustStore, conversationJsonlPath, runLaunchGate, GATE_OWNER_TOOL, GATE_TRUST_TOOL } from "../src/conversation/launch-gate.js";
import type { ClaudeStreamDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/claude/stream-driver";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-launch-gate-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;

function setup(claudeJson: unknown = {}) {
  const base = join(ROOT, `g${++n}`);
  const config = join(base, "config");
  const state = join(base, "state");
  const work = join(base, "work", "proj");
  const extra = join(base, "extra");
  for (const d of [config, state, work, extra]) mkdirSync(d, { recursive: true });
  writeFileSync(join(config, ".claude.json"), JSON.stringify(claudeJson));
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const trustFile = join(state, "conversation-trust.json");
  const store = createTrustStore(trustFile);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, "locks", s)) });
  return { base, config, work, extra, hub, budget, broker, store, trustFile, guard };
}

/** 問いが出るまで待つ（条件で待つ。上限 5 秒。重い組で tick の数が足りず揺れない様に） */
async function nextAsk(broker: ReturnType<typeof createAskBroker>, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (broker.pending().length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  const p = broker.pending()[0];
  assert.ok(p, `${timeoutMs}ms 待っても問いが出ない`);
  return p;
}
const by = { kind: "client" as const, clientId: "c1" };

/** 起こされたら数える driver（本物の claude は起こさない。pid が無いので spawn 失敗で終わる） */
function countingFactory() {
  const calls: ClaudeStreamDriverOptions[] = [];
  const factory = (o: ClaudeStreamDriverOptions) => {
    calls.push(o);
    return { pid: undefined, exited: true, send: () => false, stop: async () => {} } as never;
  };
  return { calls, factory };
}

function supervisor(t: ReturnType<typeof setup>, extra: { addDirs?: string[] } = {}) {
  const f = countingFactory();
  const s = createClaudeTestConversation({
    session: "sess",
    guard: t.guard,
    hub: t.hub,
    budget: t.budget,
    claudePath: process.execPath,
    cwd: t.work,
    env: {},
    driverFactory: f.factory,
    askBroker: t.broker,
    preflight: (signal) => runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, addDirs: extra.addDirs, store: t.store, broker: t.broker, signal }),
  });
  return { s, calls: f.calls };
}

test("信頼していない dir: 関門の ask が出て process は起きない。やめるで stopped、記録は残らない", async () => {
  const t = setup();
  const { s, calls } = supervisor(t);
  const p = s.start();
  const ask = await nextAsk(t.broker);
  assert.equal(ask.type, "permission");
  assert.equal(ask.toolName, GATE_TRUST_TOOL);
  assert.deepEqual(ask.input, { path: t.work, kind: "cwd", agent: "default" });
  assert.equal(calls.length, 0);
  assert.deepEqual(t.broker.answer(ask.askId, { decision: "deny" }, by), { ok: true, decision: "deny" });
  const r = await p;
  assert.deepEqual(r, { ok: false, reason: "gate", message: "trust_denied" });
  assert.equal(s.state, "stopped");
  assert.equal(calls.length, 0);
  assert.equal(await t.store.trusts("default", t.work), false);
  // 2 つ目の答えは already_resolved（最初の 1 つで確定）
  assert.equal((t.broker.answer(ask.askId, { decision: "allow" }, by) as { reason?: string }).reason, "already_resolved");
});

test("信頼するで起動し、center の記録（0600・agent ごと）に残り、次は問わない", async () => {
  const t = setup();
  const a = supervisor(t);
  const p = a.s.start();
  const ask = await nextAsk(t.broker);
  t.broker.answer(ask.askId, { decision: "allow" }, by);
  await p;
  assert.equal(a.calls.length, 1);
  const rec = JSON.parse(readFileSync(t.trustFile, "utf8"));
  assert.deepEqual(rec, { version: 1, agents: { default: [t.work] } });
  assert.equal(statSync(t.trustFile).mode & 0o777, 0o600);
  assert.equal(await t.store.trusts("other-agent", t.work), false);
  const b = createClaudeTestConversation({
    session: "sess2", guard: t.guard, hub: t.hub, budget: t.budget, claudePath: process.execPath, cwd: t.work, env: {},
    driverFactory: countingFactory().factory,
    preflight: (signal) => runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, store: t.store, broker: t.broker, signal }),
  });
  await b.start();
  assert.equal(t.broker.pending().length, 0);
});

test("祖先が .claude.json で信頼済みなら問わない（center の記録の祖先も同じ）", async () => {
  const t = setup();
  writeFileSync(join(t.config, ".claude.json"), JSON.stringify({ projects: { [join(t.base, "work")]: { hasTrustDialogAccepted: true } } }));
  const r = await runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, store: t.store, broker: t.broker });
  assert.deepEqual(r, { ok: true });
  assert.equal(t.broker.pending().length, 0);
  await t.store.add("x", t.base);
  assert.equal(await t.store.trusts("x", t.work), true);
});

test("--add-dir の dir も確かめる: cwd が信頼済みでも add-dir が未信頼なら問い、やめるで起きない", async () => {
  const t = setup();
  writeFileSync(join(t.config, ".claude.json"), JSON.stringify({ projects: { [t.work]: { hasTrustDialogAccepted: true } } }));
  const { s, calls } = supervisor(t, { addDirs: [t.extra] });
  const p = s.start();
  const ask = await nextAsk(t.broker);
  assert.deepEqual(ask.input, { path: t.extra, kind: "add_dir", agent: "default" });
  t.broker.answer(ask.askId, { decision: "deny" }, by);
  assert.equal((await p).ok, false);
  assert.equal(calls.length, 0);
});

test("stop() で待ちを解き、起こさない", async () => {
  const t = setup();
  const { s, calls } = supervisor(t);
  const p = s.start();
  await nextAsk(t.broker);
  await s.stop();
  await p;
  assert.equal(calls.length, 0);
  assert.equal(t.broker.pending().length, 0);
});

test("持ち主違いの resume で問う（偽の jsonl）。同じ持ち主・今の login が取れない時は問わない", async () => {
  const t = setup();
  const json = (uuid?: string) =>
    writeFileSync(join(t.config, ".claude.json"), JSON.stringify({ projects: { [t.work]: { hasTrustDialogAccepted: true } }, ...(uuid ? { oauthAccount: { accountUuid: uuid } } : {}) }));
  const jsonl = conversationJsonlPath(t.config, t.work, "sid-1");
  mkdirSync(join(jsonl, ".."), { recursive: true });
  writeFileSync(jsonl, ['{"type":"user","message":"x"}', '{"type":"session-owner","accountUuid":"acc-A","organizationUuid":"o","via":"login"}', ""].join("\n"));
  json("acc-B");
  const p = runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, resumeSessionId: "sid-1", store: t.store, broker: t.broker });
  const ask = await nextAsk(t.broker);
  assert.equal(ask.toolName, GATE_OWNER_TOOL);
  assert.deepEqual(ask.input, { sessionId: "sid-1", agent: "default" });
  t.broker.answer(ask.askId, { decision: "deny" }, by);
  assert.deepEqual(await p, { ok: false, reason: "owner_denied" });
  // 続けるなら ok
  const p2 = runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, resumeSessionId: "sid-1", store: t.store, broker: t.broker });
  t.broker.answer((await nextAsk(t.broker)).askId, { decision: "allow" }, by);
  assert.deepEqual(await p2, { ok: true });
  json("acc-A");
  assert.deepEqual(await runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, resumeSessionId: "sid-1", store: t.store, broker: t.broker }), { ok: true });
  json(undefined);
  assert.deepEqual(await runLaunchGate({ agent: "default", configDir: t.config, cwd: t.work, resumeSessionId: "sid-1", store: t.store, broker: t.broker }), { ok: true });
  assert.equal(t.broker.pending().length, 0);
});

test("R39 H1: 引き継ぎ（trustAddDirsWithCwd）は cwd が信頼済みなら add-dir を問わずに記録へ足す。新しい session は今まで通り問う", async () => {
  const t = setup({ projects: { [join(ROOT, "x")]: {} } });
  writeFileSync(join(t.config, ".claude.json"), JSON.stringify({ projects: { [t.work]: { hasTrustDialogAccepted: true } } }));
  const r = await runLaunchGate({ agent: "claude", configDir: t.config, cwd: t.work, addDirs: [t.extra], store: t.store, broker: t.broker, trustAddDirsWithCwd: true });
  assert.deepEqual(r, { ok: true });
  assert.equal(t.broker.pending().length, 0);
  assert.equal(await t.store.trusts("claude", t.extra), true);
  const t2 = setup();
  writeFileSync(join(t2.config, ".claude.json"), JSON.stringify({ projects: { [t2.work]: { hasTrustDialogAccepted: true } } }));
  const p = runLaunchGate({ agent: "claude", configDir: t2.config, cwd: t2.work, addDirs: [t2.extra], store: t2.store, broker: t2.broker });
  const ask = await nextAsk(t2.broker);
  assert.equal((ask.input as { kind?: string }).kind, "add_dir");
  t2.broker.cancelAll();
  await p.catch(() => {});
});

test("R39 H1: cwd が未信頼なら、引き継ぎでも問う", async () => {
  const t = setup();
  const p = runLaunchGate({ agent: "claude", configDir: t.config, cwd: t.work, addDirs: [t.extra], store: t.store, broker: t.broker, trustAddDirsWithCwd: true });
  const ask = await nextAsk(t.broker);
  assert.equal((ask.input as { kind?: string }).kind, "cwd");
  t.broker.cancelAll();
  await p.catch(() => {});
});
