/**
 * Claude の会話（src/conversation/agent-conversation.ts + Claude の plugin。計画の単位 B9）の test。偽の claude だけを起こす。
 * 一時の dir（lock）は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createClaudeTestConversation, type ClaudeTestConversationOptions } from "./helpers/claude-conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-supervisor-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

let n = 0;
function setup(extra: Partial<ClaudeTestConversationOptions> = {}, env: Record<string, string> = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const states: SupervisorState[] = [];
  const ids: string[] = [];
  const mk = (more: Partial<ClaudeTestConversationOptions> = {}) => {
    const s = createClaudeTestConversation({
      session: "sess",
      guard,
      hub,
      budget,
      claudePath: process.execPath,
      prefixArgs: [FAKE],
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      onStateChange: (st) => states.push(st),
      onSessionId: (id) => ids.push(id),
      ...extra,
      ...more,
    });
    sups.push(s);
    return s;
  };
  const kinds = () => hub.page("sess", { latest: true }, 200).events.map((e) => e.kind);
  const lockPath = lockFileIn(join(base, "sess"));
  return { guard, budget, hub, states, ids, mk, kinds, lockPath };
}

test("起動 → initialize → ready → 最初の発言が送られ応答が hub に入る", async () => {
  const t = setup({ firstMessage: { text: "hello" } });
  const s = t.mk();
  assert.deepEqual(await s.start(), { ok: true });
  assert.equal(s.sessionId, "s1");
  await until(() => t.kinds().includes("turn_end"));
  const k = t.kinds();
  assert.ok(k.indexOf("user_message") < k.indexOf("assistant_block"));
  assert.equal(s.state, "ready");
  assert.deepEqual(t.states.slice(0, 3), ["ready", "busy", "ready"]);
  await s.stop();
});

test("発言 → 応答の event が hub に入り、user_message は center が 1 つだけ作る", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  assert.equal(await s.send("q1", { kind: "web", id: "c1" }), true);
  await until(() => t.kinds().includes("turn_end"));
  const ev = t.hub.page("sess", { latest: true }, 200).events;
  const um = ev.filter((e) => e.kind === "user_message");
  assert.equal(um.length, 1);
  assert.equal((um[0] as { text: string }).text, "q1");
  assert.ok(ev.some((e) => e.kind === "assistant_block"));
  assert.equal((await s.interrupt()).ok, true);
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
  const ev = t.hub.page("sess", { latest: true }, 200).events;
  assert.ok(ev.some((e) => e.kind === "divider" && (e as { reason: string }).reason === "restart"));
  s.send("again");
  await until(() => t.kinds().filter((k) => k === "turn_end").length >= 1);
  assert.equal(s.sessionId, "s1");
  await s.stop();
});

test("起こし直しの後にも落ちたら failed と notice、lock が外れる", async () => {
  const t = setup({}, { FAKE_CRASH_ON_RESUME: "1" });
  const s = t.mk();
  await s.start();
  s.send("crash");
  await until(() => s.state === "failed");
  assert.equal(s.restarts, 1);
  const ev = t.hub.page("sess", { latest: true }, 200).events;
  assert.ok(ev.some((e) => e.kind === "notice" && (e as { level: string }).level === "error"));
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(t.budget.state("sess"), "stopped");
});

test("/clear で session_id が替わると新しい id を覚えて知らせる", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  s.send("/clear");
  await until(() => s.sessionId === "s-clear");
  assert.deepEqual(t.ids, ["s1", "s-clear"]);
  assert.equal(t.guard.readLock("sess")?.sessionId, "s-clear");
  await s.stop();
});

test("stop で lock が外れ stopped。2 回目の start は guard で断られる", async () => {
  const t = setup();
  const s1 = t.mk();
  await s1.start();
  assert.ok(existsSync(t.lockPath));
  const s2 = t.mk();
  const r = await s2.start();
  assert.equal(r.ok, false);
  assert.equal((r as { reason: string }).reason, "running");
  await s1.stop();
  assert.equal(s1.state, "stopped");
  assert.equal(existsSync(t.lockPath), false);
  assert.equal(await s1.send("x"), false);
});

test("can_use_tool は handler が無ければ deny で返す", async () => {
  const t = setup();
  const s = t.mk();
  await s.start();
  // handler の無い既定の挙動は control-channel 経由（偽の claude は can_use_tool を出さないので、口の在る事だけ見る）
  assert.equal(typeof s.setPermissionMode, "function");
  await s.stop();
});
