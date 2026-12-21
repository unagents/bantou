import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_NAME, type CatalogResponse, type CatalogSyncNotice } from "@agent-hand/bantou-protocol";
import { CATALOG_FILE, loadCatalogStore } from "../../../../server/utils/bantou/catalog-store";
import { createCatalogSync, type PrepareStates } from "../../../../server/utils/bantou/catalog-sync";

const C = "center-1";

async function rig(opts: { registered?: string[]; prepare?: PrepareStates; sendFails?: () => boolean; setup?: (ws: string) => Promise<void> } = {}) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-catsync-test-"));
  await opts.setup?.(ws);
  const store = await loadCatalogStore(ws);
  const registered = new Set(opts.registered ?? [C]);
  const sent: { to: string; msg: Record<string, unknown> }[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let n = 0;
  const sync = createCatalogSync({
    store,
    centers: { get: (x) => (registered.has(x) ? {} : undefined), names: () => [...registered] },
    send: async (to, text) => {
      if (opts.sendFails?.()) throw new Error("down");
      sent.push({ to, msg: JSON.parse(text) });
    },
    ...(opts.prepare ? { prepareStates: opts.prepare } : {}),
    schedule: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => void (t.live = false);
    },
    newRequestId: () => `req-${++n}`,
    intervalMs: 1000,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    responseTimeoutMs: 5,
    log: () => {},
  });
  const queries = () => sent.filter((s) => s.msg.order === "catalog-query");
  const states = () => sent.filter((s) => s.msg.order === "catalog-state");
  const fire = async (ms: number) => {
    const t = timers.filter((x) => x.live && x.ms === ms).pop();
    assert.ok(t, `timer ${ms}`);
    t.live = false;
    t.fn();
    await new Promise((r) => setImmediate(r));
  };
  const done = () => rm(ws, { recursive: true, force: true });
  return { ws, store, sync, sent, queries, states, timers, fire, registered, done };
}

const res = (requestId: string, r: Record<string, unknown>): CatalogResponse =>
  ({ protocol: PROTOCOL_NAME, callType: "reply", order: "catalog-response", requestId, ...r }) as unknown as CatalogResponse;
const snap = (id: string, revision: number) => ({ kind: "snapshot", catalogId: "cat-1", revision, plugins: [{ pluginId: "claude", enabled: true }] }) && res(id, { kind: "snapshot", catalogId: "cat-1", revision, plugins: [{ pluginId: "claude", enabled: true }] });
const notice = (revision: number): CatalogSyncNotice =>
  ({ protocol: PROTOCOL_NAME, callType: "invoke", order: "catalog-sync", catalogId: "cat-1", revision }) as CatalogSyncNotice;

test("起動・再接続で登録済みの Center に照会（初回は catalogId・revision 無し）。応答で適用して catalog-state を返す", async () => {
  const r = await rig();
  try {
    assert.equal(r.sync.status(), "unsynced");
    await r.sync.queryCenter(C, "起動時");
    assert.equal(r.queries().length, 1);
    assert.equal("catalogId" in r.queries()[0]!.msg, false);
    await r.sync.onResponse(C, snap("req-1", 3));
    assert.equal(r.sync.status(), "synced");
    // 既定の準備状態 = 仕組みが無い（ready と偽らない）
    const st = r.states()[0]!;
    assert.equal(st.to, C);
    assert.equal(st.msg.catalogId, "cat-1");
    assert.equal(st.msg.revision, 3);
    assert.deepEqual((st.msg.plugins as { state: string }[]).map((p) => p.state), ["failed"]);
    // 再接続: 今の値つき
    await r.sync.queryCenter(C, "再接続");
    assert.equal(r.queries()[1]!.msg.revision, 3);
    // 登録の無い Center へは出さない
    await r.sync.queryCenter("nobody", "x");
    assert.equal(r.queries().length, 2);
  } finally {
    await r.done();
  }
});

test("準備状態は注入した関数から取る", async () => {
  const r = await rig({ prepare: (c) => c.body.plugins.map((p) => ({ pluginId: p.pluginId, state: "ready" as const })) });
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 1));
    assert.deepEqual(r.states()[0]!.msg.plugins, [{ pluginId: "claude", state: "ready" }]);
  } finally {
    await r.done();
  }
});

test("refetch の判定で catalogId・revision 無しの照会を出し直す", async () => {
  const r = await rig();
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 3));
    await r.sync.queryCenter(C, "再接続");
    await r.sync.onResponse(C, res("req-2", { kind: "delta", catalogId: "cat-1", fromRevision: 5, revision: 6, changes: [] }));
    const q = r.queries();
    assert.equal(q.length, 3);
    assert.equal("revision" in q[2]!.msg, false);
    await r.sync.onResponse(C, snap("req-3", 6));
    assert.equal(r.store.get()?.revision, 6);
    assert.equal(r.states().length, 2);
  } finally {
    await r.done();
  }
});

test("別の Center・古い requestId・登録の無い Center の応答を捨てる", async () => {
  const r = await rig({ registered: [C, "center-2"] });
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse("center-2", snap("req-1", 1)); // 照会を出していない Center
    await r.sync.onResponse("stranger", snap("req-1", 1)); // 登録の無い
    await r.sync.onResponse(C, snap("old", 1)); // 古い id
    assert.equal(r.store.get(), undefined);
    assert.equal(r.states().length, 0);
    await r.sync.onResponse(C, snap("req-1", 2));
    assert.equal(r.store.get()?.revision, 2);
    // 1 通で閉じる: 同じ id の再送は捨てる
    await r.sync.onResponse(C, snap("req-1", 9));
    assert.equal(r.store.get()?.revision, 2);
  } finally {
    await r.done();
  }
});

test("通知: 手元と同じなら照会しない・違えば照会する・通知だけでは適用済みにしない", async () => {
  const r = await rig();
  try {
    await r.sync.onNotice(C, notice(3));
    assert.equal(r.queries().length, 1);
    assert.equal(r.sync.status(), "unsynced");
    assert.equal(r.states().length, 0);
    await r.sync.onResponse(C, snap("req-1", 3));
    await r.sync.onNotice(C, notice(3));
    assert.equal(r.queries().length, 1);
    await r.sync.onNotice(C, notice(4));
    assert.equal(r.queries().length, 2);
    assert.equal(r.queries()[1]!.msg.revision, 3);
    await r.sync.onNotice("stranger", notice(9));
    assert.equal(r.queries().length, 2);
  } finally {
    await r.done();
  }
});

test("日次: 24h ごとに revision つきで照会。失敗はバックオフ、応答で戻る。コピーは保つ", async () => {
  let down = false;
  const r = await rig({ sendFails: () => down });
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 3));
    r.sync.start();
    await r.fire(1000);
    assert.equal(r.queries().length, 2);
    assert.equal(r.queries()[1]!.msg.revision, 3);
    await r.sync.onResponse(C, res("req-2", { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.states().length, 1); // 変更なしは再送しない
    // 不達
    down = true;
    await r.fire(1000);
    assert.equal(r.sync.failures(), 1);
    await r.fire(10);
    assert.equal(r.sync.failures(), 2);
    await r.fire(20);
    await r.fire(40);
    await r.fire(40); // 上限
    assert.equal(r.sync.failures(), 5);
    assert.equal(r.store.get()?.revision, 3);
    assert.equal(r.sync.status(), "synced");
    // 回復
    down = false;
    await r.fire(40);
    const last = r.queries().at(-1)!;
    await r.sync.onResponse(C, res(last.msg.requestId as string, { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.sync.failures(), 0);
    assert.ok(r.timers.some((t) => t.live && t.ms === 1000));
    r.sync.stop();
  } finally {
    await r.done();
  }
});

test("初回でマスタが取れない（応答が無い）と未同期のままバックオフで取り直す", async () => {
  const r = await rig();
  try {
    r.sync.start();
    await r.sync.queryCenter(C, "起動時");
    await r.fire(5); // 応答の待ち切れ
    assert.equal(r.sync.failures(), 1);
    assert.equal(r.sync.status(), "unsynced");
    await r.fire(10);
    assert.equal(r.queries().length, 2);
    assert.equal("catalogId" in r.queries()[1]!.msg, false);
    r.sync.stop();
  } finally {
    await r.done();
  }
});

test("壊れた file は退避して、完全版を取り直す", async () => {
  const r = await rig({ setup: (ws) => writeFile(join(ws, CATALOG_FILE), "{ broken") });
  try {
    assert.equal((await readdir(r.ws)).filter((n) => n.includes("corrupt")).length, 1);
    await r.sync.queryCenter(C, "起動時");
    assert.equal("catalogId" in r.queries()[0]!.msg, false);
    await r.sync.onResponse(C, snap("req-1", 2));
    assert.equal(r.store.get()?.revision, 2);
  } finally {
    await r.done();
  }
});

test("読めない一時の失敗: 照会の前に読み直す", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root");
  const r = await rig({ setup: async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap("r1", 4) as never, { pendingRequestId: "r1", center: C });
    await chmod(join(ws, CATALOG_FILE), 0o000);
  } });
  try {
    assert.equal(r.store.unreadable, true);
    await chmod(join(r.ws, CATALOG_FILE), 0o600);
    await r.sync.queryCenter(C, "再接続");
    assert.equal(r.queries()[0]!.msg.revision, 4);
  } finally {
    await r.done();
  }
});
