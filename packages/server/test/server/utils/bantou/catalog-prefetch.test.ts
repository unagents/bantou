import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_NAME, type CatalogResponse } from "@agent-hand/bantou-protocol";
import { loadCatalogStore } from "../../../../server/utils/bantou/catalog-store";
import { createCatalogSync } from "../../../../server/utils/bantou/catalog-sync";
import { createCatalogPreparer } from "../../../../server/utils/bantou/catalog-prepare";
import { createCatalogPrefetcher } from "../../../../server/utils/bantou/catalog-prefetch";
import { TARGET, entry, pack, world } from "../../../../../agent-bridge/test/distribution/cache-fixture";

const C = "center-1";
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await tick(10); assert.ok(f(), "until"); };

/** 採用版 1.4.0 のコピーを適用済みで、registry には新版もある構え。 */
async function rig(o: { versions: Record<string, Buffer>; delayMs?: number; fail?: (v: string) => boolean }) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-prefetch-test-"));
  const counterFile = join(ws, "count.txt");
  await writeFile(counterFile, "");
  const w = world(o.versions, { counterFile, ...(o.delayMs ? { delayMs: o.delayMs } : {}), ...(o.fail ? { fail: o.fail } : {}) });
  const root = join(ws, "plugin-cache");
  const preparer = createCatalogPreparer({ root, target: TARGET, credentials: async () => undefined, fetch: { http: w.http }, backoffBaseMs: 10, backoffMaxMs: 40, log: () => {} });
  const store = await loadCatalogStore(ws);
  const sent: Record<string, unknown>[] = [];
  const sync = createCatalogSync({
    store, centers: { get: (x) => (x === C ? {} : undefined), names: () => [C] }, preparer,
    send: async (_to, text) => void sent.push(JSON.parse(text)), schedule: () => () => {}, newRequestId: () => "r1", log: () => {},
  });
  await sync.queryCenter(C, "t");
  await sync.onResponse(C, { protocol: PROTOCOL_NAME, callType: "reply", order: "catalog-response", requestId: "r1", kind: "snapshot", catalogId: "cat-1", revision: 1, plugins: [entry("1.4.0", o.versions["1.4.0"]!)] } as unknown as CatalogResponse);
  await until(() => sent.some((s) => s.order === "catalog-state" && (s.plugins as { state: string }[])[0]?.state === "ready"));
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const logs: string[] = [];
  const prefetch = createCatalogPrefetcher({
    cache: preparer.cache!(), copy: () => store.get(), target: TARGET, tmpRoot: join(ws, "plugin-prefetch-tmp"), credentials: async () => undefined,
    fetch: { http: w.http }, backoffBaseMs: 10, backoffMaxMs: 40,
    schedule: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => void (t.live = false); }, log: (m) => logs.push(m),
  });
  const count = (v?: string) => readFileSync(counterFile, "utf8").split("\n").filter((l) => l && (v === undefined || l === v)).length;
  const dirs = async (v: string) => readdir(join(root, "demo", v)).catch(() => [] as string[]);
  return { ws, root, preparer, store, sent, prefetch, timers, logs, count, dirs, cache: preparer.cache!(), done: () => rm(ws, { recursive: true, force: true }) };
}

test("新版を先取りしても、採用版・コピー・catalog-state は変わらず、版は置き場に在る", async () => {
  const v = { "1.4.0": pack("1.4.0"), "1.5.0": pack("1.5.0") };
  const r = await rig({ versions: v });
  const before = JSON.stringify({ copy: r.store.get(), states: r.preparer.states(r.store.get()!) });
  const nSent = r.sent.length;
  await r.prefetch.checkNow();
  assert.deepEqual(r.prefetch.states(), [{ pluginId: "demo", state: "prefetched", version: "1.5.0" }]);
  assert.deepEqual(await r.dirs("1.5.0"), [TARGET]);
  assert.equal(r.cache.resolve("demo", "1.5.0", TARGET) !== undefined, true);
  assert.equal(JSON.stringify({ copy: r.store.get(), states: r.preparer.states(r.store.get()!) }), before);
  assert.equal(r.sent.length, nSent, "Center へ何も出さない");
  assert.equal(r.store.get()!.body.plugins[0]!.pluginVersion, "1.4.0");
  await r.done();
});

test("検証に落ちる新版は置かない（manifest の版が合わない）", async () => {
  const v = { "1.4.0": pack("1.4.0"), "1.5.0": pack("1.4.1") };
  const r = await rig({ versions: v });
  await r.prefetch.checkNow();
  assert.equal(r.prefetch.states()[0]?.state, "failed");
  assert.deepEqual(await r.dirs("1.5.0"), []);
  assert.equal(r.cache.resolve("demo", "1.5.0", TARGET), undefined);
  assert.equal(r.store.get()!.body.plugins[0]!.pluginVersion, "1.4.0");
  await r.done();
});

test("失敗は項目ごとのバックオフで伸び、直ると先取りできる。新しい版が無ければ up-to-date", async () => {
  let bad = true;
  const v = { "1.4.0": pack("1.4.0"), "1.5.0": pack("1.5.0") };
  const r = await rig({ versions: v, fail: (x) => bad && x === "1.5.0" });
  r.prefetch.start();
  await r.prefetch.checkNow();
  const ms: number[] = [];
  for (let i = 0; i < 4; i++) {
    await until(() => r.timers.some((x) => x.live && x.ms <= 40));
    const t = r.timers.filter((x) => x.live && x.ms <= 40).pop()!;
    ms.push(t.ms); t.live = false; t.fn(); await tick(60);
  }
  assert.deepEqual(ms, [10, 20, 40, 40]);
  bad = false;
  const t = r.timers.filter((x) => x.live && x.ms <= 40).pop()!;
  t.live = false; t.fn();
  await until(() => r.prefetch.states()[0]?.state === "prefetched");
  assert.equal(r.store.get()!.body.plugins[0]!.pluginVersion, "1.4.0");
  r.prefetch.stop();
  assert.equal(r.timers.every((x) => !x.live), true, "stop で timer は全部止まる");
  await r.done();
});

test("新しい版が無ければ up-to-date（置き場は増えない）", async () => {
  const r = await rig({ versions: { "1.4.0": pack("1.4.0") } });
  await r.prefetch.checkNow();
  assert.deepEqual(r.prefetch.states(), [{ pluginId: "demo", state: "up-to-date" }]);
  await r.done();
});

test("採用版の準備と同じ版の並行の取得は 1 回にまとまる", async () => {
  const v = { "1.4.0": pack("1.4.0"), "1.5.0": pack("1.5.0") };
  const r = await rig({ versions: v, delayMs: 60 });
  const p = r.prefetch.checkNow();
  // discover の取得（1 回目）の後、先取りの準備の取得（2 回目）が走っている間に、採用の準備が同じ版を求める
  await until(() => r.count("1.5.0") === 2);
  const adopted = await r.cache.prepare(entry("1.5.0", v["1.5.0"]!), TARGET);
  await p;
  assert.equal(adopted.status, "ready");
  assert.equal(r.count("1.5.0"), 2, "discover の検証 1 回 + 準備 1 回（並行の準備は 1 件）");
  await r.done();
});

test("1.5.0 の先取り中も、1.4.0 の resolve と準備状態は 1.4.0 のまま", async () => {
  const v = { "1.4.0": pack("1.4.0"), "1.5.0": pack("1.5.0") };
  const r = await rig({ versions: v, delayMs: 80 });
  const p = r.prefetch.checkNow();
  await until(() => r.count("1.5.0") >= 1);
  assert.ok(r.cache.resolve("demo", "1.4.0", TARGET) !== undefined);
  assert.equal(r.cache.resolve("demo", "1.5.0", TARGET), undefined, "先取りの完了前は 1.5.0 は無い");
  assert.deepEqual(r.preparer.states(r.store.get()!), [{ pluginId: "demo", pluginVersion: "1.4.0", state: "ready" }]);
  await p;
  assert.ok(r.cache.resolve("demo", "1.4.0", TARGET) !== undefined);
  assert.deepEqual(r.preparer.states(r.store.get()!), [{ pluginId: "demo", pluginVersion: "1.4.0", state: "ready" }]);
  await r.done();
});
