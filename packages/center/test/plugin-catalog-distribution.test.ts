import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { toKurocoSource, targetMatches, settingValueProblem } from "../src/kuroco-port.ts";
import { fakeKuroco, pack, sha, SRC, TARGET, type Reg } from "./fake-kuroco.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-pcd-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

const mk = (vs: Reg) => {
  const d = dir();
  const dist = createCenterPluginDistribution({ kuroco: fakeKuroco(vs), target: TARGET });
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const admin = createPluginCatalogAdmin({ store, adopt: (r) => dist.adopt(r), distribution: dist });
  return { d, dist, store, admin };
};
const settle = async (admin: { idle(): Promise<void> }) => { await admin.idle(); await new Promise((r) => setTimeout(r, 100)); };

describe("Center の版の採用と準備", () => {
  it("追加 → 最新の安定版を採用 → revision +1・項目が入る → 準備で ready・モデルと設定スキーマが一覧に出る", async () => {
    const b1 = pack("1.0.0"), b2 = pack("1.2.0"), bpre = pack("2.0.0-beta.1");
    const t = mk({ "1.0.0": { bytes: b1 }, "1.2.0": { bytes: b2 }, "2.0.0-beta.1": { bytes: bpre } });
    const v0 = await t.admin.add({ pluginId: "demo", source: SRC });
    assert.equal(v0.revision, 0);
    await settle(t.admin);
    const c = t.store.snapshot();
    assert.equal(c.revision, 1);
    const p = c.plugins[0]!;
    assert.equal(p.pluginVersion, "1.2.0");
    assert.deepEqual(p.artifacts, [{ target: TARGET, sha256: sha(b2) }]);
    assert.deepEqual(p.execution, { modes: ["interactive", "worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: { effort: "mid", verbose: false } });
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "ready");
    assert.equal(e.lastError, null);
    assert.deepEqual(e.models, [{ id: "m1", displayName: "Model One" }, { id: "m2", displayName: "Model Two", default: true }]);
    assert.deepEqual(e.settingsSchema, { effort: { type: "string", default: "mid" }, verbose: { type: "boolean", default: false } });
    assert.ok(t.dist.status({ pluginId: "demo", pluginVersion: "1.2.0" })?.state === "ready");
    // GraphQL の一覧にも出る
    const g = (queryResolvers as any).agentPluginCatalog(null, {}, { services: { pluginCatalog: t.admin } } as unknown as GraphqlContext);
    assert.equal(g.plugins[0].models.find((m: any) => m.default).id, "m2");
  });

  it("検証に落ちる版しか無い時は失敗（理由つき）で、カタログは変わらない（採用待ちのまま）", async () => {
    const t = mk({ "1.0.0": { bytes: pack("1.0.0"), bad: true } });
    await t.admin.add({ pluginId: "demo", source: SRC });
    await t.admin.idle();
    assert.equal(t.store.snapshot().revision, 0);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "failed");
    assert.match(e.lastError!, /1\.0\.0/);
    assert.equal(e.models, null);
  });

  it("新しい版が検証に落ちる時は、検証できた次の版を採用する（落ちた版は採用しない）", async () => {
    const t = mk({ "1.0.0": { bytes: pack("1.0.0") }, "1.1.0": { bytes: pack("1.1.0"), bad: true } });
    await t.admin.add({ pluginId: "demo", source: SRC });
    await settle(t.admin);
    assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "1.0.0");
  });

  it("Center は manifest を読まず、Kuroco には source（{ versionListUrl }）・版・対象（{ os, cpu, libc? }）・期待ダイジェストだけを渡す（秘密値・資格は渡さない）", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const k = fakeKuroco(reg);
    const d = dir();
    const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET });
    const p = await dist.adopt({ pluginId: "demo", source: SRC as never });
    await dist.prepare(p);
    for (const c of k.log.prepare) assert.deepEqual(c.keys.filter((x) => x !== "expectedDigest"), ["source", "target", "version"]);
    assert.equal(k.log.prepare.at(-1)!.expectedDigest, sha(reg["1.0.0"]!.bytes));
    assert.ok(d);
    assert.deepEqual(k.log.prepare[0]!.source, { versionListUrl: SRC.url });
    assert.deepEqual(k.log.prepare[0]!.target, TARGET);
  });

  it("口の変換: source・対象 ID を Kuroco の形へ（Bantou 側の表現は変えない）", () => {
    assert.deepEqual(toKurocoSource({ type: "https", url: "https://a.test/v.json" }), { versionListUrl: "https://a.test/v.json" });
  });

  it("対象の照合: libc・runtime の省略は不問、違えば合わない", () => {
    assert.ok(targetMatches(TARGET, { os: "linux", cpu: "x64" }));
    assert.ok(targetMatches(TARGET, { os: "linux", cpu: "x64", libc: "glibc", runtime: "bun" }));
    assert.ok(!targetMatches(TARGET, { os: "linux", cpu: "x64", libc: "musl" }));
    assert.ok(!targetMatches(TARGET, { os: "linux", cpu: "x64", runtime: "node" }));
    assert.ok(!targetMatches(TARGET, { os: "darwin", cpu: "arm64" }));
  });

  it("Center の対象が無い版も採用でき、最初の行の対象で info を取る。行は全対象が artifacts に入る", async () => {
    const D = { os: "darwin", cpu: "arm64" } as const;
    const k = fakeKuroco({ "1.0.0": { bytes: pack("1.0.0", { targets: [D, { os: "linux", cpu: "arm64", libc: "musl" }] }) } });
    const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET });
    const p = await dist.adopt({ pluginId: "demo", source: SRC as never });
    assert.equal(p.artifacts.length, 2);
    assert.deepEqual(k.log.prepare[0]!.target, D);
    await dist.prepare(p);
    assert.deepEqual(k.log.prepare.at(-1)!.target, D);
  });

  it("同じ対象の行が重複する版は断る", async () => {
    const k = fakeKuroco({ "1.0.0": { bytes: pack("1.0.0", { targets: [TARGET, TARGET] }) } });
    const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET });
    await assert.rejects(dist.adopt({ pluginId: "demo", source: SRC as never }), /重複/);
  });

  it("採用できない info: modes が interactive も worker も無い・models 0 件・default 0 件または複数（暗黙の代替なし）", async () => {
    const m = (id: string, d?: boolean) => ({ id, displayName: id, ...(d ? { default: true } : {}) });
    const cases: [Parameters<typeof pack>[1], RegExp][] = [
      [{ modes: ["other"] }, /interactive も worker も無い/],
      [{ models: [] }, /models が 0 件/],
      [{ models: [m("a"), m("b")] }, /default が無い/],
      [{ models: [m("a", true), m("b", true)] }, /default が 2 件/],
      [{ settings: { e: { type: "string", default: "x", values: ["a", "b"] } } }, /default/],
    ];
    for (const [po, re] of cases) {
      const dist = createCenterPluginDistribution({ kuroco: fakeKuroco({ "1.0.0": { bytes: pack("1.0.0", po) } }), target: TARGET });
      await assert.rejects(dist.adopt({ pluginId: "demo", source: SRC as never }), re);
    }
  });

  it("modes は capabilities のとおり（worker だけなら worker だけ）", async () => {
    const dist = createCenterPluginDistribution({ kuroco: fakeKuroco({ "1.0.0": { bytes: pack("1.0.0", { modes: ["worker", "x"] }) } }), target: TARGET });
    assert.deepEqual((await dist.adopt({ pluginId: "demo", source: SRC as never })).execution.modes, ["worker"]);
  });

  it("settings の values: values 外の値は断る", () => {
    const d = { type: "string", values: ["a", "b"] } as const;
    assert.equal(settingValueProblem(d, "a"), null);
    assert.match(settingValueProblem(d, "c")!, /one of/);
  });

  it("required で default 無しのキーが空なら、状態に「設定が要る」が出る", async () => {
    const t = mk({ "1.0.0": { bytes: pack("1.0.0", { settings: { key: { type: "string", required: true } } }) } });
    await t.admin.add({ pluginId: "demo", source: SRC });
    await settle(t.admin);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "ready");
    assert.match(e.lastError!, /設定が要る: key/);
  });

  it("1 つのアーカイブの plugins[] から Bantou 側で pluginId を選ぶ", async () => {
    const t = mk({ "1.0.0": { bytes: pack("1.0.0", { plugins: ["demo", "other"] }) } });
    await t.admin.add({ pluginId: "other", source: SRC });
    await settle(t.admin);
    assert.equal(t.store.snapshot().plugins[0]!.pluginId, "other");
    assert.equal(t.dist.infoOf({ pluginId: "other", pluginVersion: "1.0.0" })!.pluginId, "other");
  });

  it("公式の宣言の初回登録の後に準備が走る（bootstrap の prepare に配線）", async () => {
    const b = pack("1.0.0");
    const t = mk({ "1.0.0": { bytes: b } });
    const decl = { pluginId: "demo", enabled: true, source: SRC, pluginVersion: "1.0.0", contractVersion: "1.0.0",
      artifacts: [{ target: TARGET, sha256: sha(b) }],
      execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} } } as never;
    const h = bootstrapPluginCatalog({ file: join(t.d, "official.json"), declarations: [decl], prepare: (p) => t.dist.prepare(p), backoffBaseMs: 10_000 });
    assert.equal(h.statuses()[0]!.state, "not-installed");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.statuses()[0]!.state, "ready");
    assert.equal(t.dist.status({ pluginId: "demo", pluginVersion: "1.0.0" })?.state, "ready");
    assert.ok(t.dist.infoOf({ pluginId: "demo", pluginVersion: "1.0.0" }));
    h.close();
  });
});
