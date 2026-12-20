/**
 * E2-2g2 a/h: 会話の道（本物の supervisor + 偽の stream の claude）の session が起きた時、止めた間に預かった知らせ（pending-sleep-messages）が
 * 準備完了の AgentEvent（B15 の onConversationAgentEvents → daemon と同じ wireReadyHandoff → gate.onReady）で 1 回だけ渡り、file が空になる。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import { createNoticeStore } from "../src/notice-store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { wireReadyHandoff } from "../src/unread-handoff.js";
import type { LinkClient } from "../src/server-link.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e2g2-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};
const held = (dir: string): number => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).reduce((n, f) => n + (JSON.parse(readFileSync(join(dir, f), "utf8")) as { records: unknown[] }).records.length, 0) : 0);

let n = 0;
function rig() {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const log = () => {};
  const agentEvents = createAgentEventHub();
  const got: { to: string; text: string }[] = [];
  let mgr!: SessionManager;
  const sup = createRemoteControlSupervisor({
    config, log,
    spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
    memoryOf: (name) => mgr.memoryOf(name),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const storeDir = join(dir, "pending-sleep-messages");
  const gate = createSleepGate({
    clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
    wake: async (name) => void (await mgr.wake(name)),
    deliver: async (to, text) => { got.push({ to, text }); return { ok: true }; },
    isSleeping: (name) => mgr.list().some((s) => s.name === name && s.sleeping),
    peerName: (x) => `${x}-cap`,
    store: createNoticeStore(storeDir, log),
    sessionNames: () => mgr.list().map((s) => s.name),
    log,
    deliverIntervalMs: 5,
    deliverTimeoutMs: 200,
  });
  mgr = createSessionManager({
    config, supervisor: sup, events: createEventHub(),
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log, waitMs: 0,
    onConversationAgentEvents: (name, evs) => agentEvents.publish(name, evs),
    onSleepChange: (name, s) => gate.sync(name, s),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: {} },
  } as Parameters<typeof createSessionManager>[0]);
  wireReadyHandoff({ events: agentEvents, infoOf: (name) => mgr.list().find((s) => s.name === name), gate: () => gate, log });
  cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); await gate.close(); });
  return { mgr, gate, got, storeDir, store: createNoticeStore(storeDir, log) };
}

test("E2g2-a 会話の道: 預かった知らせが、session の準備完了で 1 回だけ渡り、file が空になる（準備完了を重ねても重ならない）", async () => {
  const r = rig();
  r.store.save("c1", [{ text: "for-c1", status: "held" }]);
  r.store.save("other", [{ text: "for-other", status: "held" }]);
  await r.mgr.create({ name: "c1" });
  await until(() => r.got.length >= 1);
  await sleep(100);
  assert.deepEqual(r.got.filter((g) => g.to === "c1").map((g) => g.text.includes("for-c1")), [true]);
  assert.equal(r.got.some((g) => g.to !== "c1"), false, "別の session へ渡らない");
  assert.equal(held(r.storeDir), 1, "他の session の預かりだけが残る");
  assert.equal(r.mgr.conversationOf?.("c1") !== undefined, true);
});

test("E2g2-a2 会話の道: 眠っている間に預かった知らせは、起こした session の準備完了で 1 回だけ渡る", async () => {
  const r = rig();
  await r.mgr.create({ name: "s1" });
  await sleep(100);
  await r.mgr.sleep("s1");
  assert.equal(r.mgr.list().find((s) => s.name === "s1")?.sleeping, true);
  r.got.length = 0;
  await r.gate.adopt("s1", [{ id: 1, from_name: "peer", text: "while-asleep", from_id: "p1", sent_at: "2026-01-01T00:00:00Z" }], { deliver: false });
  await r.mgr.wake("s1");
  await until(() => r.got.some((g) => g.text.includes("while-asleep")));
  await sleep(150);
  assert.equal(r.got.filter((g) => g.text.includes("while-asleep")).length, 1);
  assert.equal(held(r.storeDir), 0);
  assert.equal(r.mgr.list().find((s) => s.name === "s1")?.sleeping, false);
});
