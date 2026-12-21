/**
 * #11 AP11-17: 起動の組み立て中（resume する会話を決めてから、会話の登録に入るまで）の session の定義を削除した時。
 * 動いている session と同じに扱う: 保留にし、新しい定義で旧い会話を再開しない・使っている置き場を消さない。store・引き継ぎ・session manager は本物。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { def, HandoverCenter, until, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2, { defaultModelId: "sonnet" });
const OLD = { name: "s", agentId: "a-2", conversationId: "c-old" };
const home = (h: HandoverCenter): boolean => existsSync(join(h.dir, "agent-homes", "a-2"));
const state = (c: Row): Row => c.mgr.list().find((s: Row) => s.name === "s");
const prev = (r: Row | undefined): string[] => (r?.previousSessions ?? []).map((p: Row) => p.providerSessionId);
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

/** 起動を when の所で止める門。arm してから最初の 1 回だけ止める。 */
function gateAt(when: string) {
  let armed = false;
  let open!: () => void;
  let hit!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  const reached = new Promise<void>((r) => (hit = r));
  return { reached, open: () => open(), arm: () => { armed = true; }, onLaunch: async (_n: string, w: string) => { if (armed && w === when) { armed = false; hit(); await opened; } } };
}
async function run(fx: Row, gate: ReturnType<typeof gateAt>, fn: (h: HandoverCenter) => Promise<void>): Promise<void> {
  const h = new HandoverCenter("usable");
  h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [fx] });
  try { await fn(h); } finally { gate.open(); await h.close(); }
}

const ROUTES: Record<string, { fx: Row; start: (h: HandoverCenter, gate: ReturnType<typeof gateAt>) => Promise<{ c: Row; started: Promise<unknown> }> }> = {
  復帰: {
    fx: OLD,
    async start(h, gate) { gate.arm(); const started = h.boot({ onLaunch: gate.onLaunch }); await gate.reached; return { c: h.last!, started }; },
  },
  "manager.start": {
    fx: OLD,
    async start(h, gate) { const c = await h.boot({ onLaunch: gate.onLaunch }); await until(() => state(c).state === "connected", "起きる"); await c.mgr.stop("s"); c.launches.length = 0; gate.arm(); const started = c.mgr.start("s", { resume: true }).catch(() => undefined); await gate.reached; return { c, started }; },
  },
};
for (const [route, r] of Object.entries(ROUTES)) {
  test(`${route}の組み立て中（定義を引いた後）に削除: 保留にして、旧い定義のまま起きる。置き場も残り、止まった後の送信で移る`, async () => {
    const gate = gateAt("定義を引いた後");
    await run(r.fx, gate, async (h) => {
      const { c, started } = await r.start(h, gate);
      assert.equal(state(c).state, "starting", "一覧は起動中");
      const res = await c.port.remove("a-2") as Row;
      assert.deepEqual([res.deferred, h.row("s")!.agentId, h.row("s")!.conversationId, home(h)], [["s"], "a-2", "c-old", true], "保留");
      gate.open();
      await started;
      await until(() => state(c).state === "connected", "起きる");
      assert.deepEqual([c.launches.at(-1).agentId, c.mgr.conversationOf("s").supervisor.sessionId, home(h)], ["a-2", "c-old", true], "旧い定義で旧い会話を続ける。使っている間は置き場を消さない");
      await c.mgr.stop("s");
      assert.equal(state(c).state, "stopped", "起動中の印が残らない");
      // 利用者が止めた session は、送信で起こさない（D150）: 移しだけ済み、新しい会話は明示の start で始まる
      const launched = c.launches.length;
      assert.deepEqual(await c.mgr.beforeSend("s"), { ok: true, switched: true });
      assert.deepEqual([h.row("s")!.agentId, prev(h.row("s")), c.launches.length, state(c).state, home(h)], ["a-1", ["c-old"], launched, "stopped", false], "移しだけ済み、起こさない");
      await c.mgr.start("s");
      await until(() => h.row("s")?.conversationId === "s1", "新しい会話の id");
      assert.deepEqual([h.row("s")!.agentId, prev(h.row("s")), c.launches.at(-1).agentId, home(h)], ["a-1", ["c-old"], "a-1", false]);
    });
  });
  test(`${route}の組み立て中（定義を引く前）に削除: 理由つきで断り、旧い会話は失わず、次の送信で移る`, async () => {
    const gate = gateAt("定義を引く前");
    await run(r.fx, gate, async (h) => {
      const { c, started } = await r.start(h, gate);
      assert.deepEqual((await c.port.remove("a-2") as Row).deferred, ["s"]);
      gate.open();
      await started;
      await settle();
      assert.equal(state(c).state, "error");
      assert.match(state(c).lastError, /起動の途中で、この session のエージェントが削除された/);
      assert.deepEqual([h.row("s")!.agentId, h.row("s")!.conversationId, c.launches.length], ["a-2", "c-old", 0]);
      assert.deepEqual(await c.mgr.beforeSend("s"), { ok: true, switched: true });
      await until(() => h.row("s")?.conversationId === "s1", "新しい会話の id");
      assert.deepEqual([h.row("s")!.agentId, prev(h.row("s")), c.launches.at(-1).agentId, home(h)], ["a-1", ["c-old"], "a-1", false]);
    });
  });
}
for (const [route, act] of Object.entries({ wake: (c: Row) => c.mgr.wake("s"), リセッション: (c: Row) => c.mgr.restartFresh("s") })) {
  test(`${route}の組み立て中に削除: 起動が済むのを待ってから保留にする`, async () => {
    const gate = gateAt("定義を引いた後");
    await run(route === "wake" ? { ...OLD, sleeping: true } : OLD, gate, async (h) => {
      const c = await h.boot({ onLaunch: gate.onLaunch });
      if (route !== "wake") await until(() => state(c).state === "connected", "起きる");
      gate.arm();
      const started = act(c);
      await gate.reached;
      const removing = c.port.remove("a-2") as Promise<Row>;
      await settle();
      assert.equal(h.row("s")!.agentId, "a-2");
      gate.open();
      await started;
      assert.deepEqual((await removing).deferred, ["s"]);
      assert.deepEqual([c.launches.at(-1).agentId, h.row("s")!.agentId, home(h)], ["a-2", "a-2", true]);
    });
  });
}
test("組み立ての途中で投げても、起動中の印が残らず、その後の削除で移る", async () => {
  let boom = false;
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ ...OLD, sleeping: true }] });
    const c = await h.boot({ onLaunch: () => { if (boom) throw new Error("組み立ての失敗"); } });
    boom = true;
    await c.mgr.start("s").catch(() => undefined);
    boom = false;
    assert.notEqual(state(c).state, "starting");
    assert.equal(c.mgr.inUse("s"), false);
    assert.deepEqual((await c.port.remove("a-2") as Row).deferred, []);
    assert.equal(h.row("s")!.agentId, "a-1");
  } finally { await h.close(); }
});
test("本体が止まっていても、一時チャットが開いている間は使用中と見る。次に本体を起こす時に閉じて移る", async () => {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ ...OLD, sleeping: true }] });
    const c = await h.boot();
    let open = true;
    c.mgr.temp.get = (n: string) => (open && n === "s" ? { state: "active" } : undefined);
    c.mgr.temp.closeForMain = async (n: string) => { if (n === "s") open = false; };
    assert.deepEqual((await c.port.remove("a-2") as Row).deferred, ["s"]);
    assert.equal(home(h), true);
    await c.mgr.wake("s");
    await until(() => h.row("s")?.conversationId === "s1", "新しい会話の id");
    assert.deepEqual([open, h.row("s")!.agentId, prev(h.row("s")), home(h)], [false, "a-1", ["c-old"], false]);
  } finally { await h.close(); }
});
test("起動の続きに失敗した削除が、復帰の入口で終わって行が移ったら、先に読んだ旧い会話の id で再開しない", async () => {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ ...OLD, sleeping: true }] });
    // 1 回目の center: 何も書けないまま落ちる。2 回目: 起動の続きは 1 回だけ失敗し、復帰の入口（settleFor）で終わる
    const c0 = await h.boot({ fault: (p) => { if (p === "write:sessions.json") throw new Error("落ちる"); } });
    await assert.rejects(c0.port.remove("a-2") as Promise<unknown>, /落ちる/);
    await h.shutdown();
    const rows = h.main();
    delete rows[0]!.sleeping;
    h.writeMain(rows);
    let fails = 1;
    const c = await h.boot({ fault: (p) => { if (p === "write:sessions.json" && fails-- > 0) throw new Error("1 回だけの失敗"); } });
    await until(() => h.row("s")?.conversationId !== undefined, "会話の id");
    assert.deepEqual([h.row("s")!.agentId, h.row("s")!.conversationId, prev(h.row("s")), c.launches.map((l) => l.agentId)], ["a-1", "s1", ["c-old"], ["a-1"]]);
  } finally { await h.close(); }
});
test("復帰で前の session を起こしている間の削除: まだ起こしていない行も手元で移り、新しい定義で起きる", async () => {
  const gate = gateAt("定義を引いた後");
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "first", agentId: "a-1" }, OLD, { name: "z", agentId: "a-2", sleeping: true }] });
    gate.arm();
    const booting = h.boot({ onLaunch: gate.onLaunch });
    await gate.reached; // first を起こしている途中。s と z は、読んだだけでまだ並んでいない
    const c = h.last! as Row;
    assert.deepEqual((await c.port.remove("a-2") as Row).deferred, []);
    gate.open();
    await booting;
    await until(() => h.row("s")?.conversationId === "s1", "s の会話の id");
    assert.deepEqual(c.launches.map((l: Row) => [l.name, l.agentId]), [["first", "a-1"], ["s", "a-1"]], "消した定義で起こさない");
    for (const n of ["s", "z"]) assert.equal(h.row(n)!.agentId, "a-1", `${n}: 次の保存で戻らない`);
    assert.deepEqual([prev(h.row("s")), c.mgr.list().find((x: Row) => x.name === "z").agentId], [["c-old"], "a-1"]);
  } finally { gate.open(); await h.close(); }
});
test("resession の最中に利用者の stop が来て、restartFresh の入口で印が見つかった時も、積んだ起動の区切りを取り除く", async () => {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [OLD] });
    const c = await h.boot();
    await until(() => state(c).state === "connected", "起きる");
    await c.mgr.stop("s");
    c.launches.length = 0;
    let retracted = 0;
    let outcome: unknown;
    await c.mgr.restartFresh("s", { prompt: "引継ぎ", retract: () => { retracted++; }, settle: (o: unknown) => { outcome = o; } });
    assert.deepEqual([retracted, c.launches.length, state(c).state], [1, 0, "stopped"], "区切りを 1 回取り除き、起こさない");
    void outcome;
  } finally { await h.close(); }
});
