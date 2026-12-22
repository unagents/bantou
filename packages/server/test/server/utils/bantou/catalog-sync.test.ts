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
    prepareStates: opts.prepare ?? ((copy) => copy.body.plugins.map((p) => ({ pluginId: p.pluginId, state: "failed" as const, reason: "準備の仕組みが無い（未実装）" }))),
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

const ent = (pluginId: string, enabled = true) => ({ pluginId, enabled, source: { type: "https", url: "https://dist.example.com/versions.json" }, pluginVersion: "1.0.0", artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "p.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 } });
const res = (requestId: string, r: Record<string, unknown>): CatalogResponse =>
  ({ protocol: PROTOCOL_NAME, callType: "reply", order: "catalog-response", requestId, ...r }) as unknown as CatalogResponse;
const snap = (id: string, revision: number) => res(id, { kind: "snapshot", schemaVersion: 1, catalogId: "cat-1", revision, plugins: [ent("claude")] });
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
    await r.sync.onResponse(C, res("req-2", { kind: "delta", schemaVersion: 1, catalogId: "cat-1", fromRevision: 5, revision: 6, changes: [] }));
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

test("refetch が続く（完全版にも差分・unchanged が返る）と、上限でバックオフに回る", async () => {
  const r = await rig();
  try {
    r.sync.start();
    await r.sync.queryCenter(C, "起動時"); // req-1 はコピー無し
    // 完全版の照会に unchanged を返し続ける Center
    for (let i = 1; i <= 3; i++) {
      await r.sync.onResponse(C, res(`req-${i}`, { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
      assert.equal(r.queries().length, i + 1, `取り直し ${i}`);
    }
    await r.sync.onResponse(C, res("req-4", { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.queries().length, 4, "上限の後は出さない");
    assert.equal(r.sync.failures(C), 1);
    await r.fire(10); // バックオフで取り直す
    assert.equal(r.queries().length, 5);
    r.sync.stop();
  } finally {
    await r.done();
  }
});

test("Center の替え: コピーの Center が外れたらコピーを捨て、登録されている Center から完全版を取る", async () => {
  const r = await rig({ registered: [C, "center-2"] });
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 3));
    assert.equal(r.sync.status(), "synced");
    assert.equal(await r.sync.dropOrphanCopy(), false, "登録されている間は捨てない");
    r.registered.delete(C);
    await r.sync.reconcile("Center の替え");
    assert.equal(r.sync.status(), "unsynced");
    const q = r.queries().at(-1)!;
    assert.equal(q.to, "center-2");
    assert.equal("revision" in q.msg, false, "完全版");
    await r.sync.onResponse("center-2", snap(q.msg.requestId as string, 9));
    assert.equal(r.store.get()?.center, "center-2");
    assert.equal(r.store.get()?.revision, 9);
    const files = await readdir(r.ws);
    assert.ok(files.includes(CATALOG_FILE));
  } finally {
    await r.done();
  }
});

test("日次のバックオフは Center ごとに数える（足し合わせない）", async () => {
  let downTo: string | undefined;
  const ws = await mkdtemp(join(tmpdir(), "bantou-catsync-test-"));
  const store = await loadCatalogStore(ws);
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const sync = createCatalogSync({
    prepareStates: () => [],
    store,
    centers: { get: () => ({}), names: () => ["a", "b"] },
    send: async (to) => {
      if (to === downTo) throw new Error("down");
    },
    schedule: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => void (t.live = false);
    },
    intervalMs: 1000,
    backoffBaseMs: 10,
    backoffMaxMs: 1000,
    responseTimeoutMs: 100000,
    log: () => {},
  });
  try {
    sync.start();
    downTo = "a";
    await sync.queryCenter("a", "x");
    await sync.queryCenter("b", "x");
    await sync.queryCenter("a", "x");
    assert.equal(sync.failures("a"), 2);
    assert.equal(sync.failures("b"), 0);
    // b の失敗 1 回目の待ちは base（a の失敗数を足さない）
    downTo = "b";
    await sync.queryCenter("b", "x");
    assert.equal(sync.failures("b"), 1);
    const bTimer = timers.filter((t) => t.live).at(-1)!;
    assert.equal(bTimer.ms, 10);
  } finally {
    sync.stop();
    await rm(ws, { recursive: true, force: true });
  }
});

test("再接続の検出: 接続の失敗の後の最初の成功だけ。最初からの成功・起動直後の失敗の後の成功は出ない", async () => {
  const { createReconnectWatch } = await import("../../../../server/utils/bantou/catalog-sync");
  let n = 0;
  let t = 0;
  const w = createReconnectWatch(() => void n++, { now: () => t, minIntervalMs: 60_000 });
  w(false, new Error("Not registered with broker yet"));
  w(true);
  assert.equal(n, 0, "起動直後の未登録の後の成功は出ない");
  w(true);
  assert.equal(n, 0);
  t = 100_000;
  w(false, new Error("Broker error (/send-message): 503 x"));
  w(false, new Error("connect ECONNREFUSED"));
  assert.equal(n, 0);
  w(true);
  assert.equal(n, 1, "接続の失敗の後の成功では出る");
  w(true);
  assert.equal(n, 1, "続く成功は出ない");
});

test("再接続の検出: 宛先ごとの失敗（宛先が居ない）は数えない。Center 2 つで片方が不達でも出ない", async () => {
  const { createReconnectWatch } = await import("../../../../server/utils/bantou/catalog-sync");
  let n = 0;
  const w = createReconnectWatch(() => void n++, { now: () => 0 });
  w(true);
  for (let i = 0; i < 5; i++) {
    w(false, new Error("Failed to send: peer not found"));
    w(true);
  }
  assert.equal(n, 0);
});

test("再接続の検出: 出した後は最低の間隔の間は再び出さない", async () => {
  const { createReconnectWatch } = await import("../../../../server/utils/bantou/catalog-sync");
  let n = 0;
  let t = 1000;
  const w = createReconnectWatch(() => void n++, { now: () => t, minIntervalMs: 60_000 });
  w(true);
  w(false, new Error("broker not resolved"));
  w(true);
  assert.equal(n, 1);
  t += 30_000;
  w(false, new Error("broker not resolved"));
  w(true);
  assert.equal(n, 1, "間隔の内");
  t += 31_000;
  w(false, new Error("broker not resolved"));
  w(true);
  assert.equal(n, 2, "間隔の後");
});

test("dropOrphanCopy は捨てたコピーの Center の失敗数・timer だけ消し、他の Center のバックオフを残す", async () => {
  let down = new Set<string>();
  const registered = new Set(["a", "b"]);
  const ws = await mkdtemp(join(tmpdir(), "bantou-catsync-test-"));
  const store = await loadCatalogStore(ws);
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const ids: string[] = [];
  const sync = createCatalogSync({
    prepareStates: () => [],
    store,
    centers: { get: (n) => (registered.has(n) ? {} : undefined), names: () => [...registered] },
    send: async (to, text) => {
      if (down.has(to)) throw new Error("down");
      if (to === "a") ids.push((JSON.parse(text) as { requestId: string }).requestId);
    },
    schedule: (fn, ms) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return () => void (t.live = false);
    },
    intervalMs: 1000,
    backoffBaseMs: 10,
    backoffMaxMs: 1000,
    responseTimeoutMs: 100000,
    log: () => {},
  });
  try {
    sync.start();
    await sync.queryCenter("a", "x");
    await sync.onResponse("a", snap(ids[0]!, 1));
    assert.equal(store.get()?.center, "a");
    down = new Set(["a", "b"]);
    await sync.queryCenter("b", "x");
    assert.equal(sync.failures("b"), 1);
    const bTimers = timers.filter((t) => t.live).length;
    registered.delete("a");
    assert.equal(await sync.dropOrphanCopy(), true);
    assert.equal(sync.failures("b"), 1, "b の失敗数は残る");
    assert.equal(timers.filter((t) => t.live).length, bTimers, "b の timer は残る");
  } finally {
    sync.stop();
    await rm(ws, { recursive: true, force: true });
  }
});

test("再接続・center-info の後の最初の応答は、unchanged でも catalog-state を 1 回送る（日次の unchanged では送らない）", async () => {
  const r = await rig();
  try {
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 3));
    assert.equal(r.states().length, 1);
    await r.sync.queryCenter(C, "Server の再接続");
    await r.sync.onResponse(C, res("req-2", { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.states().length, 2);
    await r.sync.queryCenter(C, "再接続");
    await r.sync.onResponse(C, res("req-3", { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.states().length, 3);
    // 日次（queryCenter でない照会）の unchanged は重複抑止のまま
    r.sync.start();
    await r.fire(1000);
    await r.sync.onResponse(C, res("req-4", { kind: "unchanged", catalogId: "cat-1", revision: 3 }));
    assert.equal(r.states().length, 3);
  } finally {
    await r.done();
  }
});

test("dropOrphanCopy は preparer の clear を呼ぶ", async () => {
  const r = await rig();
  try {
    let cleared = 0;
    await r.sync.queryCenter(C, "起動時");
    await r.sync.onResponse(C, snap("req-1", 1));
    r.registered.delete(C);
    // preparer は rig の外なので、同じ store で別の sync を作って確かめる
    const { createCatalogSync } = await import("../../../../server/utils/bantou/catalog-sync");
    const sync2 = createCatalogSync({
      store: r.store,
      centers: { get: () => undefined, names: () => [] },
      send: async () => {},
      preparer: { clear: () => void cleared++, onChange: () => {}, stop: () => {}, reconcile: () => {}, states: () => [], ref: () => undefined, startPrefetch: () => {}, prefetchNow: async () => [], prefetched: () => [] },
      log: () => {},
    });
    assert.equal(await sync2.dropOrphanCopy(), true);
    assert.equal(cleared, 1);
  } finally {
    await r.done();
  }
});
