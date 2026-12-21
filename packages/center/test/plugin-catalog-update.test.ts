import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fakeKuroco, pack, sha, SRC, TARGET, type Reg } from "./fake-kuroco.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";
import { startPluginUpdater } from "../src/plugin-catalog-update.ts";
import { existsSync } from "node:fs";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-pcu-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

async function setup(vs: Reg, down = { v: false }) {
  const d = dir();
  const dist = createCenterPluginDistribution({ kuroco: fakeKuroco(vs, down), target: TARGET });
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const admin = createPluginCatalogAdmin({ store, adopt: (r) => dist.adopt(r), distribution: dist });
  await admin.add({ pluginId: "demo", source: SRC });
  await admin.idle();
  await new Promise((r) => setTimeout(r, 100));
  let fire: (() => void) | null = null;
  const timers: number[] = [];
  const up = startPluginUpdater({
    store, distribution: dist, backoffBaseMs: 1000, intervalMs: 86_400_000,
    setTimer: (fn, ms) => { timers.push(ms); fire = fn; return {}; }, clearTimer: () => {},
  });
  return { d, dist, store, admin, up, timers, fire: () => fire!() };
}

describe("新しい安定版の定期の検知と採用", () => {
  it("起動を待たせない（最初の検知は timer 0 で予約）。新しい安定版で採用版が替わり revision +1・古い版の置き場が残る", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    assert.equal(t.store.snapshot().revision, 1);
    assert.deepEqual(t.timers, [0]);
    const seen: number[] = [];
    t.store.onChange((e) => seen.push(e.revision));
    reg["1.1.0"] = { bytes: pack("1.1.0") };
    reg["2.0.0-beta.1"] = { bytes: pack("2.0.0-beta.1") };
    t.fire(); await t.up.idle();
    const c = t.store.snapshot();
    assert.equal(c.revision, 2);
    assert.equal(c.plugins[0]!.pluginVersion, "1.1.0");
    assert.deepEqual(seen, [2]);
    assert.equal(t.up.statuses()[0]!.lastError, null);
    assert.equal(t.timers.at(-1), 86_400_000);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(t.dist.status({ pluginId: "demo", pluginVersion: "1.1.0" })?.state, "ready");
    assert.ok(t.dist.infoOf({ pluginId: "demo", pluginVersion: "1.0.0" }));
    assert.ok(t.dist.status({ pluginId: "demo", pluginVersion: "1.1.0" }));
    assert.ok(t.dist.infoOf({ pluginId: "demo", pluginVersion: "1.0.0" }), "古い版の info は消さない（置き場は Kuroco が持つ）");
    t.up.close();
  });

  it("検証に落ちる／取得できない時は現行維持・理由・バックオフ（倍々）、回復で戻る", async () => {
    const down = { v: false };
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg, down);
    reg["1.1.0"] = { bytes: pack("1.1.0"), bad: true };
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().revision, 1);
    assert.match(t.up.statuses()[0]!.lastError!, /1\.1\.0/);
    assert.equal(t.timers.at(-1), 1000);
    down.v = true;
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
    assert.equal(t.timers.at(-1), 2000);
    assert.equal(t.up.statuses()[0]!.attempts, 2);
    down.v = false;
    reg["1.1.0"] = { bytes: pack("1.1.0") };
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.1.0");
    assert.equal(t.up.statuses()[0]!.lastError, null);
    assert.equal(t.up.statuses()[0]!.attempts, 0);
    t.up.close();
  });

  it("実行設定の引き継ぎ: 正しい値は保つ・新しいキーは既定値・消えたキーは落とす・型が変わった値は既定値", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    const p = t.store.snapshot().plugins[0]!;
    await t.store.mutate([{ op: "upsert", plugin: { ...p, execution: { ...p.execution, startupTimeoutMs: 45000, settings: { effort: "high", verbose: true } } } }]);
    reg["1.1.0"] = { bytes: pack("1.1.0", { fields: [
      { key: "effort", type: "enum", default: "low", values: ["low", "high"] },
      { key: "verbose", type: "number", default: 3 },
      { key: "fresh", type: "string", default: "x" },
    ] }) };
    t.fire(); await t.up.idle();
    const e = t.store.snapshot().plugins[0]!.execution;
    assert.deepEqual(e.settings, { effort: "high", verbose: 3, fresh: "x" });
    assert.equal(e.startupTimeoutMs, 45000);
    t.up.close();
  });

  it("未対応の設定スキーマの版は採用しない（現行維持と理由）", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    reg["1.1.0"] = { bytes: pack("1.1.0", { schemaVersion: 2 }) };
    t.fire(); await t.up.idle();
    assert.equal(t.store.snapshot().revision, 1);
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
    assert.match(t.up.statuses()[0]!.lastError!, /1\.1\.0/);
    t.up.close();
  });

  it("Center の対象が無い版も採用でき、状態に理由が出る（requireTarget を要求しない）", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    reg["1.1.0"] = { bytes: pack("1.1.0", { targets: ["darwin-arm64"] }) };
    t.fire(); await t.up.idle();
    await new Promise((r) => setTimeout(r, 100));
    const p = t.store.snapshot().plugins[0]!;
    assert.equal(p.pluginVersion, "1.1.0");
    assert.deepEqual(p.artifacts.map((a) => a.target), ["darwin-arm64"]);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "failed");
    assert.match(e.lastError!, /この host の対象/);
    t.up.close();
  });

  it("最初から Center の対象が無い版も追加で採用できる", async () => {
    const d = dir();
    const dist = createCenterPluginDistribution({ kuroco: fakeKuroco({ "1.0.0": { bytes: pack("1.0.0", { targets: ["darwin-arm64"] }) } }), target: TARGET });
    const p = await dist.adopt({ pluginId: "demo", source: SRC as never });
    assert.equal(p.pluginVersion, "1.0.0");
    await assert.rejects(dist.prepare(p), /この host の対象/);
  });

  it("起動は待たせない: 開始の呼び出しは検知を同期で走らせない", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const d = dir();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    let called = 0;
    const dist = { discover: async () => { called++; return { status: "up-to-date" as const }; }, ensure() {} };
    const dist0 = createCenterPluginDistribution({ kuroco: fakeKuroco(reg), target: TARGET });
    await store.mutate([{ op: "upsert", plugin: await dist0.adopt({ pluginId: "demo", source: SRC as never }) }]);
    const up = startPluginUpdater({ store, distribution: dist });
    assert.equal(called, 0);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(called, 1);
    up.close();
  });
});

describe("見直しの直し（EP-B5c）", () => {
  async function racing(hook: (t: Awaited<ReturnType<typeof setup>>) => void) {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    t.up.close();
    reg["1.1.0"] = { bytes: pack("1.1.0") };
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
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
    t.up.close();
    let calls = 0;
    const dist = { ensure: t.dist.ensure, discover: async (c: Parameters<typeof t.dist.discover>[0]) => { calls++; await new Promise((r) => setTimeout(r, 30)); return t.dist.discover(c); } };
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
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg);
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
    const down = { v: false };
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const t = await setup(reg, down);
    let admin = createPluginCatalogAdmin({ store: t.store, distribution: t.dist, updater: t.up });
    assert.equal(admin.list().plugins[0]!.lastCheckAt, null);
    down.v = true;
    await t.up.checkNow("demo");
    const e = admin.list().plugins[0]!;
    assert.equal(typeof e.lastCheckAt, "number");
    assert.ok(e.updateError);
    down.v = false;
    await t.up.checkNow("demo");
    assert.equal(admin.list().plugins[0]!.updateError, null);
    t.up.close();
  });
});

function readdirSyncRec(d: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); out.push(p); if (n.isDirectory()) out.push(...readdirSyncRec(p)); }
  return out;
}
