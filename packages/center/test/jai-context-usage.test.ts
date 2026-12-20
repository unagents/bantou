import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { createContextUsageTracker, jaiUsageKey, type UsageTarget } from "../src/context-usage.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import type { AgentEvent } from "../src/agents/types.js";

const T0 = Date.parse("2026-11-03T10:00:00.000Z");
const mk = () => {
  const hub = createAgentEventHub();
  const targets = new Map<string, UsageTarget>();
  const changed: string[] = [];
  const tracker = createContextUsageTracker({ targets: () => [...targets.values()], onChange: (n) => changed.push(n) });
  tracker.attach(hub);
  const set = (name: string, agent: string, model: string | null, startedAt = "2026-11-03T10:00:00.000Z") => {
    const key = jaiUsageKey(agent, model);
    targets.set(name, { name, path: "/x", startedAt, running: true, freshStart: agent !== "claude", ...(key !== undefined ? { key } : {}) });
  };
  const val = (name: string, at: number, n: number): AgentEvent => ({ type: "usage", at, usedTokens: n, windowTokens: null, percent: null });
  const clear = (at: number): AgentEvent => ({ type: "usage", at, usedTokens: null, windowTokens: null, percent: null, clear: true });
  const get = (name: string) => {
    const t = targets.get(name);
    return tracker.get(name, t ? { startedAt: t.startedAt, freshStart: t.freshStart ?? false, ...(t.key !== undefined ? { key: t.key } : {}) } : undefined);
  };
  return { hub, targets, changed, tracker, set, val, clear, get };
};

test("橋: context の last-input は percent null の usage、unmeasured は clear、従来の context は従来どおり", () => {
  const got: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (e) => got.push(...e), now: () => 5 });
  b.onEvent({ at: 5, kind: "context", totalTokens: 12440, percentage: 0, basis: "last-input" } as never);
  b.onEvent({ at: 5, kind: "context", totalTokens: 0, percentage: 0, unmeasured: true } as never);
  b.onEvent({ at: 5, kind: "context", totalTokens: 100, percentage: 10, windowTokens: 1000 } as never);
  assert.deepEqual(got, [
    { type: "usage", at: 5, usedTokens: 12440, windowTokens: null, percent: null },
    { type: "usage", at: 5, usedTokens: null, windowTokens: null, percent: null, clear: true },
    { type: "usage", at: 5, usedTokens: 100, windowTokens: 1000, percent: 10 },
  ]);
});

test("値が出る → 測れないで消える → 購読に届く", () => {
  const r = mk();
  r.set("j", "jai", "m1");
  r.hub.publish("j", [r.val("j", T0 + 10, 500)]);
  assert.deepEqual([r.get("j")?.usedTokens, r.get("j")?.windowTokens, r.get("j")?.percent], [500, null, null]);
  r.hub.publish("j", [r.clear(T0 + 20)]);
  assert.equal(r.get("j"), null);
  assert.deepEqual(r.changed, ["j", "j"]);
});

test("モデルの変更・agent の切り替えで前の値が消える", () => {
  const r = mk();
  r.set("j", "jai", "m1");
  r.hub.publish("j", [r.val("j", T0 + 10, 500)]);
  r.set("j", "jai", "m2");
  assert.equal(r.get("j"), null);
  r.set("j", "jai", "m1");
  r.hub.publish("j", [r.val("j", T0 + 30, 600)]);
  r.set("j", "claude", null);
  assert.equal(r.get("j"), null);
});

test("再開・起き（startedAt の変更）・削除で消える", () => {
  const r = mk();
  r.set("j", "jai", "m1");
  r.hub.publish("j", [r.val("j", T0 + 10, 500)]);
  r.set("j", "jai", "m1", "2026-11-03T10:05:00.000Z");
  assert.equal(r.get("j"), null);
  r.hub.publish("j", [r.val("j", T0 + 400000, 700)]);
  assert.equal(r.get("j")?.usedTokens, 700);
  r.targets.delete("j");
  r.tracker.sweep();
  assert.equal(r.tracker.get("j"), null);
});

test("旧い run・別の起動から遅れて着いた値で戻らない", () => {
  const r = mk();
  r.set("j", "jai", "m1");
  r.hub.publish("j", [r.val("j", T0 + 100, 500)]);
  r.hub.publish("j", [r.clear(T0 + 200)]);
  r.hub.publish("j", [r.val("j", T0 + 150, 999)]); // 遅れた旧い値
  assert.equal(r.get("j"), null);
  r.set("j", "jai", "m1", "2026-11-03T10:05:00.000Z");
  r.hub.publish("j", [r.val("j", T0 + 1000, 123)]); // 前の起動の時刻
  assert.equal(r.get("j"), null);
});

test("2 つの JAI の session は分離。Claude の session は影響を受けない", () => {
  const r = mk();
  r.set("a", "jai", "m1");
  r.set("b", "jai", "m1");
  r.set("c", "claude", null);
  r.hub.publish("a", [r.val("a", T0 + 10, 1)]);
  r.hub.publish("b", [r.val("b", T0 + 5, 2)]);
  r.hub.publish("c", [{ type: "usage", at: T0 + 1, usedTokens: 50, windowTokens: 100, percent: 50 }]);
  r.hub.publish("a", [r.clear(T0 + 20)]);
  assert.equal(r.get("a"), null);
  assert.equal(r.get("b")?.usedTokens, 2);
  assert.equal(r.get("c")?.percent, 50);
  // claude は at が戻っても従来どおり受ける
  r.hub.publish("c", [{ type: "usage", at: T0 - 1, usedTokens: 60, windowTokens: 100, percent: 60 }]);
  assert.equal(r.get("c")?.usedTokens, 60);
});
