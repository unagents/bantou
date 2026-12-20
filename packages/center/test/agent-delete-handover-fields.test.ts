/**
 * #11 AP11-16: 引き継ぎが替える項目の 1 つずつ。file の行と、sessions の手元の行（次の保存で file に出る）の両方で確かめる。
 * どれか 1 つを引き継ぎ（migrateRow / moveRow）から外すと、その項目の test が落ちる。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2, { defaultModelId: "sonnet" });
const CX = def("cx", "codex", 3, { defaultModelId: "gpt-x" });
const FULL = { modelId: "sonnet", agentConfig: { model: "sonnet-value", other: "keep" }, conversationId: "c-old", turnCut: true, sleeping: true };

/** 引き継ぎの直後の file と、無関係の保存（手元の行を全部書く）の後の file の両方で check を行う。 */
async function both(fx: { agents: Row[]; defaultAgentId: string; row: Row; makeHandoff?: () => Promise<unknown> }, act: (c: Row) => Promise<unknown>, check: (r: Row, where: string) => void): Promise<void> {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: fx.agents, defaultAgentId: fx.defaultAgentId, main: [{ name: "s", ...fx.row }, { name: "un", agentId: "other", sleeping: true }] });
    const c = await h.boot(fx.makeHandoff ? { makeHandoff: fx.makeHandoff } : {});
    await act(c);
    check(h.row("s")!, "引き継ぎの直後の file");
    await c.mgr.setModel("un", "user-m");
    check(h.row("s")!, "手元の行を保存した後");
  } finally { await h.close(); }
}
const toClaude = { agents: [A1, A2], defaultAgentId: "a-1", row: { agentId: "a-2", ...FULL } };
const toCodex = { agents: [CX, A2], defaultAgentId: "cx", row: { agentId: "a-2", ...FULL } };
const toNone = { agents: [A2], defaultAgentId: "a-2", row: { agentId: "a-2", ...FULL, sleeping: undefined } };
const assigned = { agents: [A1], defaultAgentId: "a-1", row: { agentId: "a-2", ...FULL, conversationId: undefined, unassignedBy: { agentId: "a-2", at: "t", wasSleeping: false } } };
const remove = (c: Row) => c.port.remove("a-2");
const assign = (c: Row) => c.port.assignUnassigned("a-1");

const CASES: [string, Parameters<typeof both>[0], (c: Row) => Promise<unknown>, (r: Row) => unknown, unknown][] = [
  ["agentId", toClaude, remove, (r) => r.agentId, "a-1"],
  ["agent（種類が替わる）", toCodex, remove, (r) => r.agent, "codex"],
  ["modelId", toClaude, remove, (r) => r.modelId, "opus"],
  ["agentConfig.model（ほかの設定は残る）", toClaude, remove, (r) => r.agentConfig, { model: "opus", other: "keep" }],
  ["conversationId", toClaude, remove, (r) => r.conversationId, undefined],
  ["previousSessions", toClaude, remove, (r) => r.previousSessions?.map((p: Row) => [p.agentId, p.kind, p.providerSessionId]), [["a-2", "claude", "c-old"]]],
  ["turnCut", toClaude, remove, (r) => r.turnCut, undefined],
  ["turnCut（未割当）", toNone, remove, (r) => r.turnCut, undefined],
  ["unassignedBy（付ける）", toNone, remove, (r) => [r.unassignedBy?.agentId, r.unassignedBy?.wasSleeping], ["a-2", false]],
  ["unassignedBy（外す）", assigned, assign, (r) => r.unassignedBy, undefined],
  ["sleeping（未割当で眠らせる）", toNone, remove, (r) => r.sleeping, true],
  ["sleeping（割り当て直しで戻す）", assigned, assign, (r) => r.sleeping, undefined],
  ["sleepHandoff（種類が替わる時の引継ぎ）", { ...toCodex, makeHandoff: async () => ({ id: "h1", stored: "file" }) }, remove, (r) => [r.sleepHandoff?.id, r.sleeping], ["h1", true]],
];
for (const [name, fx, act, get, want] of CASES) {
  // 未割当の場面は、起きていた行が未割当になる形を見たい。動いている行は保留になるので、起動しない（止まっている）行にする
  const row = fx === toNone ? { ...fx, row: { ...fx.row, path: "/nonexistent-volume/s" } } : fx;
  test(`引き継ぎが替える項目: ${name}`, () => both(row, act, (r, where) => assert.deepEqual(get(r), want, where)));
}
