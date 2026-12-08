// b: 準備完了の受け渡し（gate.onReady）の配線（daemon と同じ wireReadyHandoff）。codex の session の準備完了では、claude の預かりを渡す道を通らない。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/claude/adapter.js";
import { CODEX_CAPABILITIES } from "../src/agents/codex/adapter.js";
import { createNoticeStore } from "../src/notice-store.js";
import type { LinkClient } from "../src/server-link.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { wireReadyHandoff } from "../src/unread-handoff.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-nnw-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("b: codex の session の準備完了では gate.onReady を呼ばず、預かりも渡らない。claude の session では 1 回だけ渡る", async () => {
  const store = createNoticeStore(join(work, "pending-sleep-messages"), () => {});
  const got: { to: string; text: string }[] = [];
  const gate = createSleepGate({
    clientFactory: () => ({ connect: async () => {}, close: async () => {}, send: async () => ({}), onMessage: () => () => {}, peer: { id: "s" } }) as unknown as LinkClient,
    wake: async () => {},
    deliver: async (to, text) => {
      got.push({ to, text });
      return { ok: true };
    },
    isSleeping: () => false,
    peerName: (n) => `${n}-cap`,
    store,
    sessionNames: () => ["cx", "cl"],
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 60,
  });
  // codex の名前にも預かりが在る（前に claude だった名前を codex で作り直した等）
  store.save("cx", [{ text: "for-cx", status: "held" }]);
  store.save("cl", [{ text: "for-cl", status: "held" }]);
  const called: string[] = [];
  const spy = { onReady: (n: string) => (called.push(n), gate.onReady(n)) };
  const info: Record<string, { agent?: string; capabilities: typeof CODEX_CAPABILITIES }> = {
    cx: { agent: "codex", capabilities: CODEX_CAPABILITIES },
    cl: { capabilities: CLAUDE_CAPABILITIES },
  };
  const hub = createAgentEventHub();
  const off = wireReadyHandoff({ events: hub, infoOf: (n) => info[n], gate: () => spy, log: () => {} });
  hub.publish("cx", [{ type: "ready", at: Date.now() }]);
  hub.publish("cx", [{ type: "ready", at: Date.now() }]);
  await wait(40);
  assert.deepEqual(called, []);
  assert.equal(got.length, 0);
  hub.publish("cl", [{ type: "ready", at: Date.now() }]);
  hub.publish("cl", [{ type: "ready", at: Date.now() }]);
  await wait(60);
  assert.deepEqual(called, ["cl", "cl"]);
  assert.deepEqual(got.map((g) => [g.to, g.text]), [["cl", "for-cl"]]);
  // codex の名前の預かりは渡らず残る（session を消すまで）
  assert.equal(store.loadAll().find((r) => r.session === "cx")?.records.length, 1);
  assert.equal(store.loadAll().find((r) => r.session === "cl"), undefined);
  off();
  await gate.close();
});
