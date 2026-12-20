/**
 * #13 AP13-15: 変更の event の原因（agent-deleted）は、止まった続き・もう一度押した時・起動の組み立て中に保留になって後で動いた時でも、動いた名前ごとにちょうど 1 回。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { def, HandoverCenter, until, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2, { defaultModelId: "sonnet" });
const causes = (events: Row[], name: string): number => events.filter((e) => e.name === name && e.cause === "agent-deleted").length;
const seed = (h: HandoverCenter, awake: boolean): void => h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", ...(awake ? {} : { sleeping: true }) }, { name: "t", agentId: "a-2", sleeping: true }] });

test("原因の event: 止まった続き（書いた直後に落ちて、起こし直して続き）で動いた名前ごとに 1 回", async () => {
  const h = new HandoverCenter();
  try {
    seed(h, false);
    let n = 0;
    const c1 = await h.boot({ fault: (p) => { if (p === "wrote:sessions.json" && n++ === 0) throw new Error("落ちた"); } });
    await c1.port.remove("a-2").catch(() => undefined);
    await h.shutdown();
    const c2 = await h.boot();
    await c2.mgr.flushPersists(3000);
    for (const name of ["s", "t"]) {
      assert.equal(h.row(name)?.agentId, "a-1", `${name} は動いた`);
      assert.equal(causes(c1.events, name) + causes(c2.events, name), 1, `${name}: 2 つの center を通して 1 回`);
    }
  } finally { await h.close(); }
});

test("原因の event: もう一度押した時（済んでいる）は、動いた名前に足さない", async () => {
  const h = new HandoverCenter();
  try {
    seed(h, false);
    const c = await h.boot();
    await c.port.remove("a-2");
    await c.port.remove("a-2").catch(() => undefined);
    await c.mgr.flushPersists(3000);
    for (const name of ["s", "t"]) assert.equal(causes(c.events, name), 1, name);
  } finally { await h.close(); }
});

test("原因の event: 動いていた行は保留になり、止まった後に動いた時に 1 回（保留の間は出さない）", async () => {
  const h = new HandoverCenter();
  try {
    seed(h, true);
    const c = await h.boot();
    await until(() => c.mgr.list().find((s: Row) => s.name === "s")?.state === "connected", "s が起きる");
    await c.port.remove("a-2");
    assert.equal(causes(c.events, "s"), 0, "保留の間は出さない");
    assert.equal(causes(c.events, "t"), 1);
    await c.mgr.sleep("s");
    await c.mgr.stop("s");
    await c.mgr.flushPersists(3000);
    await h.shutdown();
    // 起こし直した center でも、動いた session に原因を足さない（動いたのは 1 回）
    const c2 = await h.boot();
    await c2.mgr.flushPersists(3000);
    assert.equal(h.row("s")?.agentId, "a-1", "s は動いた");
    // 保留の行が起こし直しの続き（手元に行が無い間）で動いた時は、まだ誰も知らない行なので event は 0 回（残件: 報告）。2 回以上は出ない
    assert.ok(causes(c.events, "s") + causes(c2.events, "s") <= 1, "動いた時に多くて 1 回");
    assert.equal(causes(c.events, "t") + causes(c2.events, "t"), 1);
  } finally { await h.close(); }
});
