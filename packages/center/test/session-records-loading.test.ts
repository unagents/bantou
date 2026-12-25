/**
 * #11 AP11-18（決め D106）: center が session の記録を読み終える前に届いた操作の表（操作 × 窓）。
 * 窓 (a) = 止まった削除の続きの間（置き場の logout を待っている）。窓 (b) = 記録の読み込みが一時的に失敗して、読み直している間。
 * どちらでも、操作は読み終えるのを待ってから行われ、file と手元の一覧の両方で、1 件も消えない・2 重にならない。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createRemoteManager, type RemoteRecord } from "../src/remotes.js";
import { createResessioner } from "../src/resession.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createWorkerTracker } from "../src/worker-ws.js";
import { def, HandoverCenter, until, type BootOpts, type Row } from "./helpers/handover-center.js";

const A1 = def("a-1", "claude", 1, { defaultModelId: "opus" });
const A2 = def("a-2", "claude", 2);
const A3 = def("a-3", "claude", 3, { defaultModelId: "sonnet" });
const CX = def("cx", "codex", 4);
const NAMES = ["held", "k", "s", "t"];
type Last = NonNullable<HandoverCenter["last"]>;

/** 前の center が、動いている session（held）の在る定義 a-2 を消した後に止まった形。起動の続きで held を移し、置き場を片付ける。 */
function seed(h: HandoverCenter): void {
  h.seed({
    agents: [A1, A2, A3, CX], defaultAgentId: "a-1",
    main: [{ name: "s", agentId: "a-1", sleeping: true, conversationId: "c-s" }, { name: "t", agentId: "a-3", sleeping: true }, { name: "held", agentId: "a-2", sleeping: true }],
    others: [{ name: "k", agent: "codex", agentId: "cx", sleeping: true }],
  });
  h.writeAgents([A1, A3, CX], "a-1");
  const removed = { id: "a-2", name: "a-2", kind: "claude", createdAt: A2.createdAt, home: "own", method: null, homeDir: join(h.dir, "agent-homes", "a-2") };
  writeFileSync(join(h.dir, "agent-delete-journal.json"), JSON.stringify({ version: 1, entries: { "a-2": { op: "remove", agentId: "a-2", state: "agent_removed", startedAt: "2026-12-20T00:00:00.000Z", plan: { removed, defaultBefore: "a-1", defaultAfter: "a-1", target: { agentId: "a-1", kind: "claude" }, moves: [], deferred: ["held"], deferredMoves: {}, dividerFor: [] } } } }));
  writeFileSync(join(h.dir, "center-settings.json"), JSON.stringify({ instructions: "共通の指示", openspecUrl: "http://127.0.0.1:1/mcp" }));
}
const centerStore = (h: HandoverCenter) => createJsonObjectStore(join(h.dir, "center-settings.json"), () => {});

/** 窓を開けたまま起動する。inWindow が返ったら閉じる。戻り値は起き終えた center。 */
async function bootInWindow(h: HandoverCenter, win: "a" | "b", inWindow: (l: Last) => Promise<void>, extra: Row = {}): Promise<Row> {
  let close!: () => void;
  const gate = new Promise<void>((r) => (close = r));
  let reached!: () => void;
  const opened = new Promise<void>((r) => (reached = r));
  const hold = async (): Promise<void> => { reached(); await gate; };
  const o: BootOpts = { manager: { centerStore: centerStore(h), ...extra }, ...(win === "a" ? { beforeRemoveHome: hold } : { readFails: { n: 2, code: "EMFILE", onRead: hold } }) };
  const booting = h.boot(o);
  booting.catch(() => undefined);
  await opened;
  try { await inWindow(h.last!); } finally { close(); }
  return await booting;
}
const fileNames = (h: HandoverCenter): string[] => [...h.main(), ...h.others()].map((r) => r.name).sort();
const listNames = (m: Row): string[] => m.list().map((s: Row) => s.name).sort();
const settled = async (p: Promise<unknown>): Promise<boolean> => { let done = false; void p.then(() => (done = true), () => (done = true)); await new Promise((r) => setTimeout(r, 60)); return done; };
const create = (l: Last, h: HandoverCenter, name = "new") => l.mgr.create({ name, path: join(h.dir, "work", name), agentId: "a-1", start: false });
const settingsFile = (h: HandoverCenter): Row => JSON.parse(readFileSync(join(h.dir, "center-settings.json"), "utf8"));

interface Op { run: (l: Last, h: HandoverCenter) => Promise<unknown>; names?: string[]; check: (h: HandoverCenter, where: string) => void }
const OPS: Record<string, Op> = {
  作成: { run: create, names: [...NAMES, "new"].sort(), check: (h, w) => assert.equal(h.row("new")?.agentId, "a-1", w) },
  改名: { run: (l) => l.mgr.update({ name: "t", newName: "t2" }), names: ["held", "k", "s", "t2"], check: (h, w) => assert.equal(h.row("t2")?.agentId, "a-3", w) },
  削除: { run: (l) => l.mgr.delete("t"), names: ["held", "k", "s"], check: (h, w) => assert.equal(h.row("t"), undefined, w) },
  眠り: { run: (l) => l.mgr.sleep("s"), check: (h, w) => assert.equal(h.row("s")?.sleeping, true, w) },
  モデルの変更: { run: (l) => l.mgr.setModel("s", "haiku"), check: (h, w) => assert.equal(h.row("s")?.agentConfig?.model, "haiku", w) },
  session_の設定の変更: { run: (l) => l.mgr.updateSettings("s", { instructions: "自分の指示" }), check: (h, w) => assert.equal(h.row("s")?.settings?.instructions, "自分の指示", w) },
  共通の設定の変更: { run: (l) => l.mgr.updateCenterSettings({ outputStyle: "短く" }), check: (h, w) => assert.deepEqual(settingsFile(h), { instructions: "共通の指示", openspecUrl: "http://127.0.0.1:1/mcp", outputStyle: "短く" }, w) },
  リモートのエージェントの選択: { run: (l) => l.mgr.setRemoteAgent("s", "srv", { pluginId: "codex", modelId: "m" }), check: (h, w) => assert.deepEqual(h.row("s")?.remoteAgents, [{ server: "srv", pluginId: "codex", modelId: "m" }], w) },
  session_のエージェントの変更: { run: (l) => l.mgr.setAgent("s", "a-3", { refusal: () => null }), check: (h, w) => assert.equal(h.row("s")?.agentId, "a-3", w) },
  会話の_id_の到着: { run: (l) => l.mgr.noteConversation("k", "c-k"), check: () => undefined },
  エージェントの追加: { run: (l) => l.store.create({ name: "追加", kind: "claude", path: null }), check: (h, w) => assert.equal(h.agents().filter((a) => a.name === "追加").length, 1, w) },
  既定の変更: { run: (l) => l.store.setDefault("a-3"), check: (h, w) => { assert.equal(JSON.parse(readFileSync(join(h.dir, "agents.json"), "utf8")).defaultAgentId, "a-3", w); assert.deepEqual(h.agents().map((a) => a.id), ["a-1", "a-3", "cx"], w); } },
  エージェントの削除: { run: (l) => l.port.remove("a-3"), check: (h, w) => { assert.equal(h.row("t")?.agentId, "a-1", w); assert.deepEqual(h.agents().map((a) => a.id), ["a-1", "cx"], w); } },
};
for (const [win, what] of [["a", "止まった削除の続きの間"], ["b", "記録を読み直している間"]] as const) {
  for (const [name, op] of Object.entries(OPS)) {
    test(`窓 (${win}) ${what}の ${name}: 読み終えるのを待って行い、file と一覧で 1 件も消えず 2 重にならない`, async () => {
      const h = new HandoverCenter("usable");
      try {
        seed(h);
        let p!: Promise<unknown>;
        let early: { done: boolean; names: string[] } | undefined;
        const c = await bootInWindow(h, win, async (l) => {
          p = op.run(l, h);
          p.catch(() => undefined);
          early = { done: await settled(p), names: fileNames(h) };
        });
        assert.deepEqual(early, { done: false, names: NAMES }, "窓の間は、待つ。file は変わらない");
        await p;
        const want = op.names ?? NAMES;
        assert.deepEqual(fileNames(h), want, "file");
        assert.deepEqual(listNames(c.mgr), want, "一覧");
        op.check(h, "操作の後");
        assert.equal(h.row("held")?.agentId, "a-1", "止まった削除の続きも終わる");
        assert.equal(h.journal(), null);
        await h.shutdown();
        const c2 = await h.boot({ manager: { centerStore: centerStore(h) } });
        await c2.mgr.setModel("k", "gpt-6.3-astra"); // 次の保存でも消えない（codex の一覧に在る id。一覧に無い物は断る = D115）
        assert.deepEqual([fileNames(h), listNames(c2.mgr)], [want, want], "起動し直した後");
        op.check(h, "起動し直した後");
      } finally { await h.close(); }
    });
  }

  test(`窓 (${win}) ${what}の一覧は「読み込み中」。読み終えたら、画面が取り直す event が出る`, async () => {
    const h = new HandoverCenter("usable");
    const ask = (m: Row) => (queryResolvers.sessions as (...a: unknown[]) => Row)({}, {}, { services: { sessions: m } });
    try {
      seed(h);
      let n = 0;
      const c = await bootInWindow(h, win, async (l) => {
        const r = ask(l.mgr);
        assert.deepEqual([r.reachable, r.sessions], [false, []]);
        assert.match(String(r.reason), /読み込んでいる/);
        assert.ok(!/直して/.test(String(r.reason)), "壊れた時の文と分ける");
        n = l.events.length;
      });
      const r = ask(c.mgr);
      assert.deepEqual([r.reachable, r.reason, listNames(c.mgr)], [true, null, NAMES]);
      assert.ok(c.events.slice(n).length > 0, "event が出る");
    } finally { await h.close(); }
  });

  test(`窓 (${win}) ${what}に messenger の message が届く: 消えず、1 回だけ渡る`, async () => {
    const h = new HandoverCenter("usable");
    const msg = (id: number, text: string) => ({ id, from_id: "p", from_name: "相手", text, sent_at: `2026-12-21T00:00:0${id}.000Z` });
    const notices = createNoticeStore(join(h.dir, "pending-notices"), () => {});
    const kept = createNoticeStore(join(h.dir, "pending-sleep"), () => {});
    const sent: string[] = [];
    let gate: ReturnType<typeof createSleepGate> | undefined;
    try {
      seed(h);
      // 前の center が残した預かり
      kept.save("t", [{ text: "前の物", status: "held" }]);
      notices.save("k", [{ text: "前の知らせ", status: "held" }]);
      const wire = (mgr: Row) => {
        const names = (): string[] => mgr.list().map((s: Row) => s.name);
        const keepUnknown = (): boolean => mgr.recordsProblem() !== null;
        gate = createSleepGate({
          restoring: true, clientFactory: () => ({ connect: async () => {}, close: async () => {}, onMessage: () => () => {}, peer: { id: "me" } }) as never,
          wake: async () => undefined, deliver: async (n: string, t: string) => { sent.push(`${n}:${t.replace(/^\[[^\]]*\] /, "")}`); return { ok: true }; },
          isSleeping: (n: string) => names().includes(n), peerName: (n: string) => n, store: kept, sessionNames: names, keepUnknown, log: () => {}, deliverIntervalMs: 5,
        } as never);
        const bridge = createStandInBridge({
          gate: { sync: async () => {}, drop: async () => {} }, isStandIn: (n: string) => n === "k", isSleeping: () => false, stateOf: () => "idle",
          enqueue: async (n: string, t: string) => { const pre = await mgr.beforeSend(n); if (!pre.ok) return { queued: false, reason: pre.reason }; sent.push(`${n}:${t}`); return { queued: true }; },
          probe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }), alreadyDelivered: async (n: string, t: string) => sent.some((x) => x === `${n}:${t}` || (x.startsWith(`${n}:`) && x.includes(t))),
          sessionNames: names, keepUnknown, store: notices, log: () => {}, timing: { timerMs: 20 },
        } as never);
        return { gate, bridge };
      };
      let w!: ReturnType<typeof wire>;
      await bootInWindow(h, win, async (l) => {
        w = wire(l.mgr);
        await w.gate.adopt("t", [msg(1, "窓の間の物")] as never, { deliver: false });
        w.bridge.deliverAwake("k", msg(2, "窓の間の知らせ") as never);
        await new Promise((r) => setTimeout(r, 60));
        assert.deepEqual(kept.loadAll().find((r) => r.session === "t")?.records.length, 2, "前の物も窓の間の物も file に在る");
        assert.deepEqual(notices.loadAll().find((r) => r.session === "k")?.records.length, 2);
      });
      w.bridge.restoreStored();
      await w.gate.restoreStored();
      const want = ["k:前の知らせ", "k:窓の間の知らせ", "t:前の物", "t:窓の間の物"];
      const seen = (): string[] => [...new Set(want.filter((x) => sent.some((y) => y.split(":")[0] === x.split(":")[0] && y.includes(x.split(":")[1]!))))];
      await until(() => seen().length === want.length, `全部渡る: ${JSON.stringify(sent)}`);
      for (const x of want) assert.equal(sent.filter((y) => y.split(":")[0] === x.split(":")[0] && y.endsWith(x.split(":")[1]!)).length, 1, `${x} は 1 回だけ`);
    } finally { await gate?.close(); await h.close(); }
  });
}

test("起きている session が並ぶ起動: 読み終えた所で全部が一覧に出て、まだ起こしていない session の操作も効く", async () => {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, A3], defaultAgentId: "a-1", main: ["a", "b", "c", "d", "e"].map((name) => ({ name, agentId: "a-1" })) });
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    let at!: () => void;
    const first = new Promise<void>((r) => (at = r));
    const booting = h.boot({ onLaunch: async (n, when) => { if (n === "a" && when === "定義を引く前") { at(); await held; } } });
    await first;
    const { mgr } = h.last!;
    assert.deepEqual(listNames(mgr), ["a", "b", "c", "d", "e"], "1 つ目を起こしている間も、全部が一覧に在る");
    assert.ok(mgr.list().every((s: Row) => s.state === "starting"), "これから起こす session も「起動中」と見せる");
    const ops = Promise.all([mgr.update({ name: "b", newName: "b2" }), mgr.delete("c"), mgr.sleep("d"), mgr.setAgent("e", "a-3", { refusal: () => null }), create(h.last!, h, "new")]);
    await ops;
    go();
    const c = await booting;
    const want = ["a", "b2", "d", "e", "new"];
    assert.deepEqual([fileNames(h), listNames(c.mgr)], [want, want]);
    const state = (n: string): unknown[] => { const i = c.mgr.list().find((s: Row) => s.name === n); return [i.state === "connected" || i.state === "starting", i.sleeping, i.agentId]; };
    assert.deepEqual([state("a"), state("b2"), state("d"), state("e"), state("new")], [[true, false, "a-1"], [true, false, "a-1"], [false, true, "a-1"], [true, false, "a-3"], [false, false, "a-1"]]);
    assert.equal(c.launches.filter((l) => l.name === "b2").length, 1, "2 重に起こさない");
    assert.deepEqual(c.launches.filter((l) => ["c", "d", "b"].includes(l.name)), [], "消した・眠らせた・改名した前の名前では起こさない");
  } finally { await h.close(); }
});

test("読み終わらない・途中で止める・読み込みが投げる時に、待っている操作が残らない", async () => {
  const h = new HandoverCenter("usable");
  try {
    seed(h);
    const before = h.main();
    // 上限: 理由つきで断り、後から行わない
    await bootInWindow(h, "a", async (l) => {
      await assert.rejects(l.mgr.create({ name: "late", path: join(h.dir, "work", "late"), agentId: "a-1", start: false }), /読み込んでいる.*もう一度/);
    }, { loadWaitMs: 80 }).then((c) => assert.deepEqual(listNames(c.mgr), NAMES, "断った操作は、後から行わない"));
    assert.ok(!existsSync(join(h.dir, "work", "late")));
    assert.deepEqual(fileNames(h), NAMES);
    await h.shutdown();
    // center が止まる
    writeFileSync(join(h.dir, "sessions.json"), JSON.stringify(before));
    let waiting!: Promise<unknown>;
    const stopped = await bootInWindow(h, "b", async (l) => {
      waiting = create(l, h, "gone");
      waiting.catch(() => undefined);
      l.mgr.stopRestore("center が終わる");
      await assert.rejects(waiting, /center が終わる/);
      await assert.rejects(l.mgr.setModel("s", "x"), /center が終わる/);
    });
    assert.deepEqual(stopped.mgr.list(), [], "止めた後は、読んでも並べない・起こさない");
    assert.deepEqual(h.main(), before, "file は変わらない");
    await h.shutdown();
    // 読み込みが思わぬ所で投げる
    const bad = await h.boot({ manager: { centerStore: { load: async () => { throw new Error("思わぬ失敗"); }, save: async () => undefined }, legacyMcp: undefined } }).catch((e: Error) => e);
    const mgr = h.last!.mgr;
    assert.ok(bad);
    await assert.rejects(Promise.race([mgr.setModel("nobody", "x"), new Promise((r) => setTimeout(() => r("待ったまま"), 3000))]), /未定義の session/);
  } finally { await h.close(); }
});

test("眠りの依頼（画面・道具の入口）も、読み終えるのを待つ（「未定義の session」と断らない）", async () => {
  const h = new HandoverCenter("usable");
  try {
    seed(h);
    let p!: Promise<Row>;
    await bootInWindow(h, "a", async (l) => {
      const info = (n: string) => l.mgr.list().find((s: Row) => s.name === n);
      const r = createResessioner({ info, sleepNow: (n: string) => l.mgr.sleep(n), ready: () => l.mgr.whenLoaded(), core: {}, dir: join(h.dir, "handoffs"), log: () => {} } as never);
      p = r.requestSleep("s") as Promise<Row>;
      p.catch(() => undefined);
      assert.equal(await settled(p), false);
    });
    const r = await p;
    assert.deepEqual([r.accepted, r.sleeping], [true, true]);
  } finally { await h.close(); }
});

test("center 共通の設定を読めない起動: 設定の変更で、読めなかった設定を上書きしない。一時的な失敗は読み直す", async () => {
  const h = new HandoverCenter("usable");
  const before = JSON.stringify({ instructions: "共通の指示", openspecUrl: "http://127.0.0.1:1/mcp" });
  const store = (n: number) => {
    let fails = n;
    return createJsonObjectStore(join(h.dir, "center-settings.json"), () => {}, { waits: [1, 1, 1], readFile: async (p: string) => { if (fails-- > 0) throw Object.assign(new Error("EMFILE: 読めない"), { code: "EMFILE" }); return readFileSync(p, "utf8"); } });
  };
  try {
    seed(h);
    writeFileSync(join(h.dir, "center-settings.json"), before);
    const c = await h.boot({ manager: { centerStore: store(99) } });
    await assert.rejects(c.mgr.updateCenterSettings({ outputStyle: "短く" }), /上書きしない.*EMFILE/);
    assert.equal(readFileSync(join(h.dir, "center-settings.json"), "utf8"), before);
    await h.shutdown();
    const c2 = await h.boot({ manager: { centerStore: store(2) } });
    await c2.mgr.updateCenterSettings({ outputStyle: "短く" });
    assert.deepEqual(settingsFile(h), { ...JSON.parse(before), outputStyle: "短く" });
  } finally { await h.close(); }
});

// ---- リモートの起動の控え（remotes.json） ----
const SERVERS = ["srv-a", "srv-b"];
function remotesOn(dir: string, o: { readFile?: (p: string) => Promise<string>; waits?: number[] } = {}) {
  const launched: string[] = [];
  const changed: string[] = [];
  const tracker = createWorkerTracker({ now: () => 1, silentMs: 60_000 });
  const manager = createRemoteManager({
    link: { connected: () => true, launch: async (server: string) => void launched.push(server), stop: async () => {}, targetOf: async () => ({ ok: false }), listServers: async () => [], onCenterInfoRequest: () => {}, sendCenterInfo: async () => {} } as never,
    store: createJsonListStore<RemoteRecord>(join(dir, "remotes.json"), () => {}, o), log: () => {}, tracker, wsUrl: () => "ws://127.0.0.1:1/ws", summaryCheckMs: 0, onSummaryChange: (s) => void changed.push(s),
  });
  return { manager, tracker, launched, changed };
}
const remoteFile = (dir: string): string[] => JSON.parse(readFileSync(join(dir, "remotes.json"), "utf8")).map((r: Row) => `${r.session}@${r.server}`).sort();
const seedRemotes = (dir: string): void => writeFileSync(join(dir, "remotes.json"), JSON.stringify(SERVERS.map((server) => ({ remote_id: `s-cap@${server}`, session: "s", server, serverName: server, createdAt: "t" }))));

test("リモートの控えを読み終える前の起動の依頼・止める依頼・結果の到着: 控えは 1 件も消えない", async () => {
  const h = new HandoverCenter("usable");
  try {
    seedRemotes(h.dir);
    const r = remotesOn(h.dir);
    const sent = r.manager.send({ owner: "t", server: "srv-c", prompt: "x" });
    sent.catch(() => undefined);
    r.tracker.note("s-cap"); // worker の ws の書き込み（結果の到着）
    const early = [await settled(sent), remoteFile(h.dir)];
    assert.deepEqual(early, [false, ["s@srv-a", "s@srv-b"]]);
    const stop = r.manager.stop({ owner: "s", server: "srv-b" });
    await r.manager.restore();
    await sent;
    await stop;
    const want = ["s@srv-a", "t@srv-c"];
    assert.deepEqual([remoteFile(h.dir), r.manager.list().map((x) => `${x.session}@${x.server}`).sort(), r.launched], [want, want, ["srv-c"]]);
    r.tracker.note("s-cap");
    assert.ok(r.changed.includes("s"), "読み終える前に届いた結果も、控えの集計に出る");
    assert.equal(r.manager.list({ owner: "s" })[0]!.state, "running");
    const again = remotesOn(h.dir);
    await again.manager.restore();
    assert.equal(again.manager.list().length, 2, "起動し直した後");
  } finally { await h.close(); }
});
test("リモートの控えを読めない起動: 控えを残せない起動は送らない。file を上書きしない。一時的な失敗は読み直す", async () => {
  const h = new HandoverCenter("usable");
  const failing = (n: number) => { let k = n; return { waits: [1, 1], readFile: async (p: string) => { if (k-- > 0) throw Object.assign(new Error("EMFILE: 読めない"), { code: "EMFILE" }); return readFileSync(p, "utf8"); } }; };
  try {
    seedRemotes(h.dir);
    const r = remotesOn(h.dir, failing(99));
    await r.manager.restore();
    await assert.rejects(r.manager.send({ owner: "t", server: "srv-c", prompt: "x" }), /控えを読めていない.*EMFILE/);
    await r.manager.stop({ owner: "s", server: "srv-a" });
    assert.deepEqual([remoteFile(h.dir), r.launched], [["s@srv-a", "s@srv-b"], []]);
    const ok = remotesOn(h.dir, failing(2));
    await ok.manager.restore();
    assert.equal(ok.manager.list().length, 2);
  } finally { await h.close(); }
});
