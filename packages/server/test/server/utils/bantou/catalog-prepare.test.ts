import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_NAME, type CatalogResponse } from "@agent-hand/bantou-protocol";
import { loadCatalogStore } from "../../../../server/utils/bantou/catalog-store";
import { createCatalogSync } from "../../../../server/utils/bantou/catalog-sync";
import { createCatalogPreparer, prepareFailureReason } from "../../../../server/utils/bantou/catalog-prepare";
import { ReadCredential } from "@agent-hand/bantou-agent-bridge/distribution";
import { TARGET, entry, pack, world } from "../../../../../agent-bridge/test/distribution/cache-fixture";

const C = "center-1";
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await tick(10); assert.ok(f(), "until"); };

async function rig(o: { versions?: Record<string, Buffer>; fail?: (v: string) => boolean; delayMs?: number; credentials?: (h: string) => Promise<ReadCredential | undefined>; target?: string; seed?: boolean } = {}) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-catprep-test-"));
  const counterFile = join(ws, "count.txt");
  await writeFile(counterFile, "");
  const versions = o.versions ?? { "1.0.0": pack("1.0.0") };
  const w = world(versions, { counterFile, ...(o.delayMs ? { delayMs: o.delayMs } : {}), ...(o.fail ? { fail: o.fail } : {}) });
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const preparer = createCatalogPreparer({
    root: join(ws, "plugin-cache"), target: o.target ?? TARGET, credentials: o.credentials ?? (async () => undefined),
    fetch: { http: w.http }, backoffBaseMs: 10, backoffMaxMs: 40,
    schedule: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => void (t.live = false); }, log: () => {},
  });
  const store = await loadCatalogStore(ws);
  const sent: Record<string, unknown>[] = [];
  const sync = createCatalogSync({
    store, centers: { get: (x) => (x === C ? {} : undefined), names: () => [C] }, preparer,
    send: async (_to, text) => void sent.push(JSON.parse(text)), schedule: () => () => {}, newRequestId: () => "r1", log: () => {},
  });
  const states = () => sent.filter((s) => s.order === "catalog-state");
  const lastPlugins = () => (states().at(-1)?.plugins ?? []) as { pluginId: string; state: string; reason?: string }[];
  const apply = async (plugins: unknown[], revision = 1) => {
    await sync.queryCenter(C, "t");
    await sync.onResponse(C, { protocol: PROTOCOL_NAME, callType: "reply", order: "catalog-response", requestId: "r1", kind: "snapshot", catalogId: "cat-1", revision, plugins } as unknown as CatalogResponse);
  };
  const count = async () => (await import("node:fs")).readFileSync(counterFile, "utf8").split("\n").filter(Boolean).length;
  return { ws, sync, store, preparer, sent, states, lastPlugins, apply, count, timers, versions, done: () => rm(ws, { recursive: true, force: true }) };
}

test("適用で準備が走り、preparing の後に ready を返す（適用は待たない）", async () => {
  const r = await rig({ delayMs: 30 });
  await r.apply([entry("1.0.0", r.versions["1.0.0"]!)]);
  assert.equal(r.lastPlugins()[0]?.state, "preparing");
  await until(() => r.lastPlugins()[0]?.state === "ready");
  assert.equal(r.states().length, 2);
  await r.done();
});

test("失敗は failed + 理由、プラグインごとのバックオフで再試行して ready に戻る", async () => {
  let bad = true;
  const r = await rig({ fail: () => bad });
  await r.apply([entry("1.0.0", r.versions["1.0.0"]!)]);
  await until(() => r.lastPlugins()[0]?.state === "failed");
  assert.match(r.lastPlugins()[0]!.reason!, /取得失敗（http-error）/);
  const t = r.timers.filter((x) => x.live).pop()!;
  assert.equal(t.ms, 10);
  bad = false;
  t.live = false; t.fn();
  await until(() => r.lastPlugins()[0]?.state === "ready");
  await r.done();
});

test("失敗が続くとバックオフが伸びる（上限あり）", async () => {
  const r = await rig({ fail: () => true });
  await r.apply([entry("1.0.0", r.versions["1.0.0"]!)]);
  const ms: number[] = [];
  for (let i = 0; i < 5; i++) {
    await until(() => r.timers.some((x) => x.live));
    const t = r.timers.filter((x) => x.live).pop()!;
    ms.push(t.ms); t.live = false; t.fn(); await tick();
  }
  assert.deepEqual(ms, [10, 20, 40, 40, 40]);
  await r.done();
});

test("対象非対応は failed（対象非対応）", async () => {
  const r = await rig({ target: "darwin-arm64" });
  await r.apply([entry("1.0.0", r.versions["1.0.0"]!)]);
  await until(() => r.lastPlugins()[0]?.state === "failed");
  assert.match(r.lastPlugins()[0]!.reason!, /^対象非対応（no-artifact）/);
  await r.done();
});

test("検証失敗・認証無しの理由の分類", () => {
  assert.match(prepareFailureReason("sha256-mismatch", "x"), /^検証失敗/);
  assert.match(prepareFailureReason("http-error", "host/x returned 401"), /^認証無し/);
  assert.ok(prepareFailureReason("http-error", "x".repeat(2000)).length <= 500);
});

test("並行の適用でも取得は 1 回", async () => {
  const r = await rig({ delayMs: 50 });
  const e = entry("1.0.0", r.versions["1.0.0"]!);
  await r.apply([e], 1);
  await r.apply([e], 2);
  await until(() => r.lastPlugins()[0]?.state === "ready");
  assert.equal(await r.count(), 1);
  await r.done();
});

test("無効化された項目は準備しない（状態にも出さない）", async () => {
  const r = await rig();
  await r.apply([{ ...entry("1.0.0", r.versions["1.0.0"]!), enabled: false }]);
  await tick(80);
  assert.equal(await r.count(), 0);
  assert.deepEqual(r.lastPlugins(), []);
  await r.done();
});

test("無効化で準備を止め、置き場の dir は消さない", async () => {
  const r = await rig();
  const e = entry("1.0.0", r.versions["1.0.0"]!);
  await r.apply([e], 1);
  await until(() => r.lastPlugins()[0]?.state === "ready");
  await r.apply([{ ...e, enabled: false }], 2);
  assert.deepEqual(r.lastPlugins(), []);
  assert.ok((await readdir(join(r.ws, "plugin-cache", "demo", "1.0.0"))).includes(TARGET));
  await r.done();
});

test("起動の時にコピーが在れば準備する（prepareStored）", async () => {
  const r = await rig();
  await r.apply([entry("1.0.0", r.versions["1.0.0"]!)]);
  await until(() => r.lastPlugins()[0]?.state === "ready");
  // 同じ workspace で作り直す（再起動）。取得済みなので取得は増えない
  const store2 = await loadCatalogStore(r.ws);
  assert.ok(store2.get());
  const sent2: Record<string, unknown>[] = [];
  const p2 = createCatalogPreparer({ root: join(r.ws, "plugin-cache"), target: TARGET, credentials: async () => undefined, fetch: { http: async () => { throw new Error("no network"); } }, log: () => {} });
  const sync2 = createCatalogSync({ store: store2, centers: { get: () => ({}), names: () => [C] }, preparer: p2, send: async (_t, text) => void sent2.push(JSON.parse(text)), schedule: () => () => {}, log: () => {} });
  sync2.prepareStored();
  await until(() => sent2.some((s) => (s.plugins as { state: string }[])?.[0]?.state === "ready"));
  assert.equal(await r.count(), 1);
  await r.done();
});

test("資格は Server の host の設定から取る（Center の値は使わない）", async () => {
  const hosts: string[] = [];
  const r = await rig({ credentials: async (h) => { hosts.push(h); return new ReadCredential("host-token"); } });
  const e = { ...entry("1.0.0", r.versions["1.0.0"]!), token: "center-secret", credentials: { token: "center-secret" } };
  await r.apply([e]);
  await until(() => r.lastPlugins()[0]?.state === "ready" || r.lastPlugins()[0]?.state === "failed");
  assert.ok(hosts.includes("registry.npmjs.org"));
  assert.ok(!JSON.stringify(r.sent).includes("center-secret"));
  assert.ok(!JSON.stringify(r.sent).includes("host-token"));
  await r.done();
});

test("同じ状態なら catalog-state を送り直さない", async () => {
  const r = await rig();
  const e = entry("1.0.0", r.versions["1.0.0"]!);
  await r.apply([e], 1);
  await until(() => r.lastPlugins()[0]?.state === "ready");
  const n = r.states().length;
  r.preparer.reconcile(r.store.get()!);
  await tick(50);
  assert.equal(r.states().length, n);
  await r.done();
});
