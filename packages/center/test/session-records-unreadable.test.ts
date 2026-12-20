/**
 * #11 AP11-17（決め D99）: 起動の時に session の記録を読めない時。
 * 一時的な失敗は読み直す。読めない間は、「一覧に無い」を理由に利用者の物（預かりの message・眠りの依頼・承認・前の設定）を捨てず、画面に理由を返す。
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentDeleteHandover } from "../src/agent-delete-handover.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createNoticeStore } from "../src/notice-store.js";
import { createSleepGate } from "../src/sleep-gate.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { createJsonListStore } from "../src/store.js";
import { def, HandoverCenter, type Row } from "./helpers/handover-center.js";
import { testTmp } from "./helpers/test-tmp.js";

const A1 = def("a-1", "claude", 1);
const CX = def("cx", "codex", 2);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
const withDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(testTmp(), "unreadable-"));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
};
const failWith = (code: string): Error => Object.assign(new Error(`${code}: 読めない`), { code });

// ---- 読み直し ----
for (const code of ["EMFILE", "EBUSY", "EAGAIN"]) {
  test(`loadStrict: 一時的な失敗（${code}）は、短い間をおいて読み直す。ずっと続けば投げる`, () => withDir(async (dir) => {
    const p = join(dir, "s.json");
    writeFileSync(p, JSON.stringify([{ name: "a" }]));
    let fails = 2;
    let reads = 0;
    const store = (n: number) => { fails = n; reads = 0; return createJsonListStore<Row>(p, () => {}, { waits: [1, 1, 1], readFile: async (f) => { reads++; if (fails-- > 0) throw failWith(code); return readFile(f, "utf8"); } }); };
    assert.deepEqual(await store(2).loadStrict!(), [{ name: "a" }]);
    assert.equal(reads, 3);
    await assert.rejects(store(99).loadStrict!(), new RegExp(code));
    assert.equal(reads, 4, "数回で諦める");
  }));
}
test("loadStrict: 壊れた JSON・権限の失敗は読み直さない。空の file の文は、消せば空から始まる事を言う", () => withDir(async (dir) => {
  const p = join(dir, "s.json");
  let reads = 0;
  const store = createJsonListStore<Row>(p, () => {}, { waits: [1, 1, 1], readFile: async (f) => { reads++; return readFile(f, "utf8"); } });
  assert.deepEqual(await store.loadStrict!(), [], "無い file は空");
  writeFileSync(p, "[{");
  reads = 0;
  await assert.rejects(store.loadStrict!(), /JSON として不正/);
  writeFileSync(p, "");
  await assert.rejects(store.loadStrict!(), /空（0 byte）.*消して center を起動し直すと、空の一覧から始まる/);
  writeFileSync(p, "[]");
  chmodSync(p, 0o000);
  await assert.rejects(store.loadStrict!(), /EACCES/);
  assert.equal(reads, 3);
}));
test("削除の続き（起動の時）も、一時的な読み込みの失敗で止まったままにしない", () => withDir(async (dir) => {
  writeFileSync(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [A1] }));
  writeFileSync(join(dir, "agent-delete-journal.json"), JSON.stringify({ version: 1, entries: {} }));
  let fails = 2;
  const read = (p: string): string => { if (fails-- > 0) throw failWith("EMFILE"); return readFileSync(p, "utf8"); };
  assert.equal((await createAgentDeleteHandover({ dir, readFile: read, readWaits: [1, 1, 1] }).resume()).blocked, null);
  fails = 99;
  assert.match((await createAgentDeleteHandover({ dir, readFile: read, readWaits: [1, 1, 1] }).resume()).blocked ?? "", /EMFILE/);
}));

// ---- 読めない間 ----
/** which の file を読めなくして起こした center。names = 読めない側に在る session。 */
async function unreadable(which: "sessions.json" | "agent-sessions.json", fn: (c: Row, h: HandoverCenter, hidden: string, shown: string) => Promise<void>, extra: Row = {}): Promise<void> {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1, CX], defaultAgentId: "a-1", main: [{ name: "cl", agentId: "a-1", sleeping: true }], others: [{ name: "co", agent: "codex", agentId: "cx", sleeping: true }] });
    writeFileSync(join(h.dir, which), "");
    const c = await h.boot(extra);
    const [hidden, shown] = which === "sessions.json" ? ["cl", "co"] : ["co", "cl"];
    assert.deepEqual(c.mgr.list().map((s: Row) => s.name), [shown]);
    await fn(c, h, hidden!, shown!);
  } finally { await h.close(); }
}
const keep = (c: Row) => (): boolean => (c.mgr.recordsProblem?.() ?? null) !== null;
for (const which of ["sessions.json", "agent-sessions.json"] as const) {
  test(`${which} を読めない間: 預かりの message（身代わりの橋・眠りの gate）を消さない。読めた session の分は今までどおり渡す`, () => unreadable(which, async (c, h, hidden, shown) => {
    const sessionNames = (): string[] => c.mgr.list().map((s: Row) => s.name);
    const rec = (text: string) => [{ text, status: "held" as const }];
    const notices = createNoticeStore(join(h.dir, "pending-notices"), () => {});
    notices.save(hidden, rec("隠れた session への知らせ"));
    notices.save(shown, rec("見えている session への知らせ"));
    const tried: string[] = [];
    const bridge = createStandInBridge({
      gate: { sync: async () => {}, drop: async () => {} }, isStandIn: () => true, isSleeping: () => false, stateOf: () => "idle",
      enqueue: async (n) => { tried.push(n); return { queued: false, reason: "まだ" }; },
      probe: () => ({ running: true, afterAbort: false, firstTurnStarted: true, conversationId: "c1" }),
      sessionNames, keepUnknown: keep(c), store: notices, log: () => {},
    } as never);
    bridge.restoreStored();
    await tick();
    assert.deepEqual(notices.loadAll().map((r) => r.session).sort(), [hidden, shown].sort());
    assert.equal(notices.loadAll().find((r) => r.session === hidden)!.records[0]!.text, "隠れた session への知らせ");
    assert.ok(tried.includes(shown) && !tried.includes(hidden), "在るか分からない session へは渡しに行かない");

    const kept = createNoticeStore(join(h.dir, "pending-sleep"), () => {});
    kept.save(hidden, rec("隠れた session への message"));
    kept.save(shown, rec("見えている session への message"));
    const sent: string[] = [];
    const gate = createSleepGate({
      clientFactory: () => ({ connect: async () => {}, close: async () => {}, onMessage: () => () => {}, peer: { id: "p" } }) as never,
      wake: async (n: string) => void sent.push(`起こす:${n}`), deliver: async (n: string) => { sent.push(n); return { ok: true }; },
      isSleeping: (n: string) => sessionNames().includes(n), peerName: (n: string) => n, store: kept, sessionNames, keepUnknown: keep(c), log: () => {}, deliverIntervalMs: 5,
    } as never);
    await gate.restoreStored();
    for (let i = 0; i < 100 && !sent.includes(shown); i++) await tick();
    assert.ok(sent.includes(shown));
    assert.deepEqual(kept.loadAll().map((r) => [r.session, r.records[0]!.text]), [[hidden, "隠れた session への message"]]);
    assert.ok(!sent.some((x) => x.includes(hidden)));
    await gate.close();
  }));
  test(`${which} を読めない間: 読めない session と同じ名前になり得る作成・改名は、前の session の物を消す前に断る`, () => unreadable(which, async (c, h, hidden, shown) => {
    for (const [what, act] of [["作成", () => c.mgr.create({ name: hidden, path: join(h.dir, "work", "other"), agentId: "a-1", start: false })], ["改名", () => c.mgr.update({ name: shown, newName: hidden })]] as const)
      await assert.rejects(act(), /記録を読めていないので.*できない/, what);
    assert.deepEqual(c.dropped, [], "承認・預かり・引継ぎの後始末（onDeleted / onRenamed）を呼ばない");
    assert.deepEqual(c.mgr.list().map((s: Row) => s.name), [shown]);
  }));
  test(`${which} を読めない間: 一覧の答えに理由を載せる`, () => unreadable(which, async (c) => {
    const r = await (queryResolvers.sessions as (...a: unknown[]) => Row)({}, {}, { services: { sessions: c.mgr } });
    assert.match(String(r.reason), /直して center を起動し直す/);
    assert.ok(String(r.reason).includes(`/${which}`), "どの file か");
    // sessions.json を読めない間は一覧が信用できない（画面は「つながらない」と同じく、今までの一覧・下書きを捨てない）。agent-sessions.json だけなら claude の session は普段どおり操作できる
    assert.equal(r.reachable, which !== "sessions.json");
  }));
  test(`${which} を読めない間: リモートの起動は、選択が無いと見なさず「読めない」として扱う`, () => unreadable(which, async (c, _h, hidden, shown) => {
    assert.deepEqual([c.mgr.remoteAgentRecordOf(hidden).nameless, c.mgr.remoteAgentRecordOf(shown).nameless], [true, false]);
  }));
}
test("読めている時は、今までどおり: 一覧に理由は無く、無い session の預かりは消す", async () => {
  const h = new HandoverCenter("usable");
  try {
    h.seed({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "cl", agentId: "a-1", sleeping: true }] });
    const c: Row = await h.boot();
    const r = await (queryResolvers.sessions as (...a: unknown[]) => Row)({}, {}, { services: { sessions: c.mgr } });
    assert.deepEqual([r.reachable, r.reason], [true, null]);
    const notices = createNoticeStore(join(h.dir, "pending-notices"), () => {});
    notices.save("gone", [{ text: "x", status: "held" }]);
    createStandInBridge({ gate: { sync: async () => {}, drop: async () => {} }, isStandIn: () => true, isSleeping: () => false, stateOf: () => "idle", enqueue: async () => ({ queued: false, reason: "" }), probe: () => undefined, sessionNames: () => ["cl"], keepUnknown: keep(c), store: notices, log: () => {} } as never).restoreStored();
    assert.deepEqual(notices.loadAll(), []);
    await c.mgr.create({ name: "n", path: join(h.dir, "work", "n"), agentId: "a-1", start: false });
    assert.deepEqual(c.dropped, ["消した:n"], "作成の前の後始末は今までどおり");
  } finally { await h.close(); }
});
test("sessions.json を読めない間は、前の版の接続の設定（mcp-connections.json）を移した事にして退けない", () => {
  let retired = 0;
  const conn = { type: "http", url: "https://example.invalid/mcp" };
  return unreadable("sessions.json", async () => {
    assert.equal(retired, 0);
  }, { legacyConnections: { load: () => ({ exists: true, data: { version: 1, common: {}, sessions: { cl: { x: conn } } } }), retire: () => { retired++; } } });
});
