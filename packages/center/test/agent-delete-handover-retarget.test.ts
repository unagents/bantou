/**
 * #11 AP11-18（決め D107）: 途中で止まった削除の続きは、続きの時の定義と既定から移し先を引き直す。
 * 止まっている間に利用者が替えた既定を巻き戻さない。見せた見積りと違えば実行せずに新しい見積りを返す。返した移し先と、実際の移し先が一致する。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2);
const A3 = def("a-3", "claude", 3, { defaultModelId: "sonnet" });
const CX = def("cx", "codex", 4, { defaultModelId: "gpt-x" });
const view = (e: Row): Row => ({ targetAgentId: e.newDefaultId, targetModelId: e.newDefaultModelId, willBeUnassigned: e.willBeUnassigned, movingCount: e.movingCount, deferredCount: e.deferredCount });
const ui = (c: Row, id: string, expected: Row): Promise<Row> => (mutationResolvers.deleteNamedAgentWithHandover as (...a: unknown[]) => Promise<Row>)({}, { id, confirmed: true, expected }, { services: { namedAgents: c.store } });
const agentsFile = (h: HandoverCenter): Row => JSON.parse(readFileSync(join(h.dir, "agents.json"), "utf8"));
const withCenter = async (fn: (h: HandoverCenter) => Promise<void>): Promise<void> => { const h = new HandoverCenter("usable"); try { await fn(h); } finally { await h.close(); } };
/** point の書き込みで 1 回だけ落ちる。 */
const failOnce = (point: string, nth = 1) => { let n = nth; return (p: string): void => { if (p === point && --n === 0) throw new Error(`そこで落ちた: ${p}`); }; };
const names = (h: HandoverCenter): string[] => [...h.main(), ...h.others()].map((r) => r.name).sort();

/** 続きのさせ方。 */
const HOW: Record<string, (c: Row, h: HandoverCenter) => Promise<Row | null>> = {
  もう一度の削除: async (c) => ui(c, "a-2", view(await c.port.estimate("a-2"))),
  起動し直し: async (_c, h) => { await h.shutdown(); await h.boot(); return null; },
  session_の起動の入口: async (c) => { await c.mgr.settleFor("s"); return null; },
};
for (const [how, go] of Object.entries(HOW)) {
  for (const [to, kind] of [[A3, "同じ種類"], [CX, "種類が替わる"]] as const) {
    test(`計画だけで止まった後に既定を替える（${kind}）→ ${how}: 今の既定へ移り、替えた既定は戻らない`, () => withCenter(async (h) => {
      h.seed({ agents: [A1, A2, A3, CX], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true, conversationId: "c-old" }, { name: "t", agentId: "a-2", sleeping: true }] });
      const c = await h.boot({ fault: failOnce("write:sessions.json") });
      const first = await c.port.estimate("a-2");
      assert.equal(first.newDefaultId, "a-1");
      await assert.rejects(ui(c, "a-2", view(first)));
      assert.ok(h.journal(), "止まっている");
      await c.store.setDefault(to.id);
      const r = await go(c, h);
      assert.deepEqual([h.row("s")!.agentId, h.row("t")!.agentId, h.row("s")!.modelId], [to.id, to.id, to.defaultModelId], "今の既定へ");
      assert.deepEqual([agentsFile(h).defaultAgentId, h.agents().map((a) => a.id)], [to.id, ["a-1", "a-3", "cx"]], "替えた既定のまま、定義は消える");
      if (r) assert.deepEqual([r.executed, r.estimate.newDefaultId, r.estimate.moves.map((m: Row) => m.toAgentId)], [true, to.id, [to.id, to.id]], "返した移し先と同じ");
      assert.deepEqual([names(h), h.journal()], [["s", "t"], null]);
    }));
  }
}

test("止まっている間に既定が替わったら、前に見せた見積りでは実行せず、新しい見積りを返す", () => withCenter(async (h) => {
  h.seed({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  const c = await h.boot({ fault: failOnce("write:sessions.json") });
  const first = await c.port.estimate("a-2");
  await assert.rejects(ui(c, "a-2", view(first)));
  await c.store.setDefault("a-3");
  const r = await ui(c, "a-2", view(first));
  assert.deepEqual([r.executed, r.removed, r.estimate.newDefaultId, r.estimate.newDefaultModelId], [false, false, "a-3", "sonnet"]);
  assert.deepEqual([h.row("s")!.agentId, h.agents().length], ["a-2", 3], "何もしていない");
  // 引き継ぎの口を直に使う時も同じ
  const direct = await c.handover.remove("a-2", first);
  assert.deepEqual([direct.removed, direct.estimate.newDefaultId, direct.differences.length > 0], [false, "a-3", true]);
  assert.equal(h.row("s")!.agentId, "a-2");
  const ok = await ui(c, "a-2", view(r.estimate));
  assert.deepEqual([ok.executed, h.row("s")!.agentId, agentsFile(h).defaultAgentId], [true, "a-3", "a-3"]);
}));

// 種類が替わる移しは 2 つの file をまたぐ。移し先に書いた行は、その先のまま終える（別の file へもう 1 行作らない）
for (const point of ["wrote:agent-sessions.json", "write:sessions.json", "wrote:sessions.json", "write:agents.json", "wrote:agents.json"]) {
  for (const how of ["もう一度の削除", "起動し直し"]) {
    test(`移し先に書いた後（${point}）で止まってから既定を替える → ${how}: 書いた行はそのまま、2 重にならない。既定は戻らない`, () => withCenter(async (h) => {
      h.seed({ agents: [A1, A2, CX], defaultAgentId: "cx", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
      const c = await h.boot({ fault: failOnce(point) });
      await assert.rejects(c.port.remove("a-2"));
      await c.store.setDefault("a-1");
      if (how === "起動し直し") { await h.shutdown(); await h.boot(); } else await c.port.remove("a-2");
      assert.deepEqual([names(h), h.row("s")!.agentId, h.row("s")!.agent], [["s"], "cx", "codex"]);
      assert.deepEqual([agentsFile(h).defaultAgentId, h.agents().map((a) => a.id), h.journal()], ["a-1", ["a-1", "cx"], null]);
    }));
  }
}

test("引き直した移し先で書いた直後に落ちて、また既定が替わっても、2 重にならない", () => withCenter(async (h) => {
  h.seed({ agents: [A1, A2, CX], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  let at: string | null = "write:sessions.json";
  const c = await h.boot({ fault: (p) => { if (p === at) { at = null; throw new Error("落ちた"); } } });
  await assert.rejects(c.port.remove("a-2"));
  await c.store.setDefault("cx");
  at = "wrote:agent-sessions.json";
  await assert.rejects(c.port.remove("a-2"));
  await c.store.setDefault("a-1");
  await h.shutdown();
  const c2 = await h.boot();
  assert.deepEqual([names(h), h.row("s")!.agentId, c2.mgr.list().length], [["s"], "cx", 1]);
  assert.deepEqual([agentsFile(h).defaultAgentId, h.journal()], ["a-1", null]);
}));

test("保留の移しの途中で止まった後に既定を替える: 今の既定へ移る。もう一度の削除が返す移し先も同じ", () => withCenter(async (h) => {
  h.seed({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", sleeping: true }] });
  let running = true;
  let at: string | null = null;
  const c = await h.boot({ isRunning: () => running, fault: (p) => { if (p === at) { at = null; throw new Error("落ちた"); } } });
  assert.deepEqual((await c.port.remove("a-2") as Row).deferred, ["s"]);
  running = false;
  at = "write:sessions.json";
  await assert.rejects(c.mgr.applyDeferred("s"));
  await c.store.setDefault("a-3");
  const again = await c.handover.remove("a-2");
  assert.deepEqual([again.already, again.estimate.newDefaultId, h.row("s")!.agentId], [true, "a-3", "a-3"]);
  assert.deepEqual([agentsFile(h).defaultAgentId, h.journal()], ["a-3", null]);
}));

test("割り当て直しが止まった後に既定が替わる: 起動の続きは今の既定へ移す。定義が無くなっていれば、未割当のまま残す", () => withCenter(async (h) => {
  const gone = { unassignedBy: { agentId: "a-9", at: "t", wasSleeping: true }, agentId: "a-9", sleeping: true };
  for (const [agents, def, want] of [[[A1, A3], "a-3", "a-3"], [[], null, "a-9"]] as const) {
    h.seed({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s", ...gone }] });
    const c = await h.boot({ fault: failOnce("write:sessions.json") });
    await assert.rejects(c.port.assignUnassigned!("a-1"));
    h.writeAgents([...agents], def);
    await h.shutdown();
    await h.boot();
    assert.deepEqual([h.row("s")!.agentId, h.row("s")!.unassignedBy?.agentId, h.journal()], [want, want === "a-9" ? "a-9" : undefined, null]);
    await h.shutdown();
  }
}));
