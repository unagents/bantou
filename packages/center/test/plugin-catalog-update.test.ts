// 新しい版の定期の検知（updater）。検知そのもの（discover）は公式 SDK に版の一覧が無く未対応（#91）なので、
// updater の動き（予約・採用・現行維持・バックオフ・競合）は、結果を差し替えられる discover で確かめる。
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { archive, fakeKuroco, sha, SRC, TARGET } from "./fake-kuroco.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { createCenterPluginDistribution, type DiscoverOutcome } from "../src/plugin-catalog-distribution.ts";
import { startPluginUpdater } from "../src/plugin-catalog-update.ts";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-pcu-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

const plug = (v: string, o: Record<string, unknown> = {}): CatalogPlugin => ({
  pluginId: "demo", enabled: true, source: SRC, pluginVersion: v, contractVersion: "1.0.0",
  artifacts: [{ target: TARGET, artifactId: `${v}/a.tar.gz`, sha256: sha(v) }],
  execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} }, ...o,
}) as never;
const found = (v: string): DiscoverOutcome => ({ status: "found", plugin: plug(v) });
const keep = (reason: string): DiscoverOutcome => ({ status: "keep-current", reason });

/** 採用済みの demo 1.0.0 と、結果を差し替えられる discover（next.r）を持つ updater。timer は手で進める。 */
async function setup(next: { r: DiscoverOutcome } = { r: { status: "up-to-date" } }) {
  const d = dir();
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  await store.mutate([{ op: "upsert", plugin: plug("1.0.0") }]);
  const ensured: string[] = [];
  const dist = { discover: async (_c: CatalogPlugin): Promise<DiscoverOutcome> => next.r, ensure: (p: CatalogPlugin): void => { ensured.push(p.pluginVersion); } };
  const admin = createPluginCatalogAdmin({ store });
  let fire: (() => void) | null = null;
  const timers: number[] = [];
  const up = startPluginUpdater({
    store, distribution: dist, backoffBaseMs: 1000, intervalMs: 86_400_000,
    setTimer: (fn, ms) => { timers.push(ms); fire = fn; return {}; }, clearTimer: () => {},
  });
  return { d, dist, store, admin, up, timers, ensured, next, fire: () => fire!() };
}

describe("新しい安定版の定期の検知と採用", () => {
  it("起動を待たせない（最初の検知は timer 0 で予約）。新しい版が見つかれば採用版が替わり revision +1・準備を始める", async () => {
    const t = await setup();
    assert.equal(t.store.snapshot().revision, 1);
    assert.deepEqual(t.timers, [0]);
    const seen: number[] = [];
    t.store.onChange((e) => seen.push(e.revision));
    t.next.r = found("1.1.0");
    t.fire(); await t.up.idle();
    const c = t.store.snapshot();
    assert.equal(c.revision, 2);
    assert.equal(c.plugins[0]!.pluginVersion, "1.1.0");
    assert.deepEqual(seen, [2]);
    assert.equal(t.up.statuses()[0]!.lastError, null);
    assert.equal(t.timers.at(-1), 86_400_000);
    assert.deepEqual(t.ensured, ["1.1.0"]);
    t.up.close();
  });

  it("検知できない時は現行維持・理由・バックオフ（倍々）、回復で戻る", async () => {
    const t = await setup();
    t.next.r = keep("1.1.0 は検証に落ちた");
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().revision, 1);
    assert.match(t.up.statuses()[0]!.lastError!, /1\.1\.0/);
    assert.equal(t.timers.at(-1), 1000);
    t.next.r = keep("offline");
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
    assert.equal(t.timers.at(-1), 2000);
    assert.equal(t.up.statuses()[0]!.attempts, 2);
    t.next.r = found("1.1.0");
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.1.0");
    assert.equal(t.up.statuses()[0]!.lastError, null);
    assert.equal(t.up.statuses()[0]!.attempts, 0);
    t.up.close();
  });

  it("本物の distribution の discover は未対応（#91）: 採用版は変わらず、理由が残る", async () => {
    const d = dir();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    await store.mutate([{ op: "upsert", plugin: plug("1.0.0") }]);
    const dist = createCenterPluginDistribution({ kuroco: fakeKuroco({ "https://example.test/demo/1.0.0/a.tar.gz": archive("1.0.0") }), target: TARGET });
    const up = startPluginUpdater({ store, distribution: dist, setTimer: () => ({}), clearTimer: () => {} });
    await up.checkNow("demo");
    assert.equal(store.snapshot().revision, 1);
    assert.equal(store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
    assert.match(up.statuses()[0]!.lastError!, /#91/);
    up.close();
  });

  it("起動は待たせない: 開始の呼び出しは検知を同期で走らせない", async () => {
    const d = dir();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    let called = 0;
    const dist = { discover: async () => { called++; return { status: "up-to-date" as const }; }, ensure() {} };
    await store.mutate([{ op: "upsert", plugin: plug("1.0.0") }]);
    const up = startPluginUpdater({ store, distribution: dist });
    assert.equal(called, 0);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(called, 1);
    up.close();
  });
});

describe("見直しの直し（EP-B5c）", () => {
  async function racing(hook: (t: Awaited<ReturnType<typeof setup>>) => void) {
    const t = await setup();
    t.up.close();
    t.next.r = found("1.1.0");
    // 検知の採用の mutate が積まれる直前に、管理者の操作がキューの先に入る
    const store = { snapshot: () => t.store.snapshot(), onChange: (f: Parameters<typeof t.store.onChange>[0]) => t.store.onChange(f), read: t.store.read, mutate: (ops: Parameters<typeof t.store.mutate>[0]) => { hook(t); return t.store.mutate(ops); } };
    const up = startPluginUpdater({ store, distribution: t.dist, backoffBaseMs: 1000, setTimer: () => ({}), clearTimer: () => {} });
    await up.checkNow("demo");
    await t.store.mutate([]); // 管理者の操作（キューの中）が済むまで待つ
    up.close();
    return t;
  }
  it("C: 検知中に管理者が実行設定を変えたら、検知は古い値で上書きしない", async () => {
    const t = await racing((t) => { void t.admin.setExecution("demo", { ...t.store.snapshot().plugins[0]!.execution, startupTimeoutMs: 45000 }); });
    const p = t.store.snapshot().plugins[0]!;
    assert.equal(p.pluginVersion, "1.0.0");
    assert.equal(p.execution.startupTimeoutMs, 45000);
  });
  it("C: 検知中に削除されたら復活させない", async () => {
    const t = await racing((t) => { void t.admin.remove("demo"); });
    assert.equal(t.store.snapshot().plugins.length, 0);
  });
  it("C: 検知中に無効にされたら有効に戻さない", async () => {
    const t = await racing((t) => { void t.admin.setEnabled("demo", false); });
    const p = t.store.snapshot().plugins[0]!;
    assert.equal(p.enabled, false);
    assert.equal(p.pluginVersion, "1.0.0");
  });
  it("D: checkNow が重なっても同じ項目の検知は 1 つだけ", async () => {
    const t = await setup();
    t.up.close();
    let calls = 0;
    const dist = { ensure: t.dist.ensure, discover: async (c: CatalogPlugin) => { calls++; await new Promise((r) => setTimeout(r, 30)); return t.dist.discover(c); } };
    const live = new Set<unknown>(); let made = 0;
    const up = startPluginUpdater({ store: t.store, distribution: dist, setTimer: () => { const x = {}; live.add(x); made++; return x; }, clearTimer: (x) => { live.delete(x); } });
    live.clear();
    await Promise.all([up.checkNow("demo"), up.checkNow("demo")]);
    assert.equal(calls, 1);
    up.close();
    assert.equal(live.size, 0, "timer を漏らさない");
    assert.ok(made >= 1);
  });
  it("A: 有効にした時に準備を始める。無効で準備されていない項目は preparing にしない", async () => {
    const t = await setup();
    t.up.close();
    const ensured: string[] = [];
    const admin = createPluginCatalogAdmin({ store: t.store, distribution: { ensure: (p) => { ensured.push(p.pluginId); }, status: () => undefined, infoOf: () => null } });
    await admin.setEnabled("demo", false);
    assert.equal(admin.list().plugins[0]!.state, "not-installed");
    assert.deepEqual(ensured, []);
    await admin.setEnabled("demo", true);
    assert.deepEqual(ensured, ["demo"]);
    assert.equal(admin.list().plugins[0]!.state, "preparing");
  });
  it("B: 一覧に検知の最後の時刻と、現行を維持した理由が出る", async () => {
    const t = await setup();
    const admin = createPluginCatalogAdmin({ store: t.store, updater: t.up });
    assert.equal(admin.list().plugins[0]!.lastCheckAt, null);
    t.next.r = keep("offline");
    await t.up.checkNow("demo");
    const e = admin.list().plugins[0]!;
    assert.equal(typeof e.lastCheckAt, "number");
    assert.ok(e.updateError);
    t.next.r = { status: "up-to-date" };
    await t.up.checkNow("demo");
    assert.equal(admin.list().plugins[0]!.updateError, null);
    t.up.close();
  });
});
