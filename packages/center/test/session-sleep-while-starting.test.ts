/** #11 AP11-18: 起動の組み立て中に眠らせた session は、眠らせた返事の時から一覧で「眠り」と出る（残りの組み立てが済むまで「起動中・眠りでない」と出ない）。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";

for (const at of ["定義を引く前", "定義を引いた後"] as const) for (const asleep of [false, true]) test(`${asleep ? "眠っていた" : "止まっていた"} session の起動の組み立て中（${at}）に眠らせる: 返事も一覧も「眠り」。組み立てが済んでも起きない`, async () => {
  const h = new HandoverCenter("usable");
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  let reached!: () => void;
  const assembling = new Promise<void>((r) => (reached = r));
  try {
    h.seed({ agents: [def("a-1")], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-1", ...(asleep ? { sleeping: true } : {}) }] });
    let hold = false;
    const c = await h.boot({ onLaunch: async (_n, when) => { if (hold && when === at) { reached(); await held; } } });
    const seen = (): unknown[] => { const s = c.mgr.list().find((x: Row) => x.name === "s"); return [s.state, s.sleeping]; };
    if (!asleep) await c.mgr.stop("s");
    hold = true;
    const waking = c.mgr.start("s", { resume: true }).catch((e: Error) => e);
    await assembling;
    assert.deepEqual(seen(), ["starting", false], "眠らせる前は「起動中」");
    const r = await c.mgr.sleep("s");
    assert.deepEqual([[r.state, r.sleeping], seen(), c.mgr.inUse("s")], [["stopped", true], ["stopped", true], true], "眠りと見せる。定義はまだ使っている扱い");
    go();
    await waking;
    assert.deepEqual([seen(), c.mgr.inUse("s"), h.row("s")?.sleeping], [["stopped", true], false, true]);
  } finally { go(); await h.close(); }
});
