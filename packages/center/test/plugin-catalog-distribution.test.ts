import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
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
    assert.deepEqual(p.artifacts, [{ target: TARGET, artifactId: "bantou-demo-1.2.0.tgz", sha256: sha(b2) }]);
    assert.deepEqual(p.execution, { modes: ["interactive", "worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: { effort: "mid", verbose: false } });
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "ready");
    assert.equal(e.lastError, null);
    assert.deepEqual(e.models, { models: [{ id: "m1", label: "Model One" }, { id: "m2", label: "Model Two" }], defaultModelId: "m2" });
    assert.equal(e.settingsSchema!.fields[0]!.key, "effort");
    assert.ok(t.dist.status({ pluginId: "demo", pluginVersion: "1.2.0" })?.state === "ready");
    // GraphQL の一覧にも出る
    const g = (queryResolvers as any).agentPluginCatalog(null, {}, { services: { pluginCatalog: t.admin } } as unknown as GraphqlContext);
    assert.equal(g.plugins[0].models.defaultModelId, "m2");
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

  it("Center は manifest を読まず、Kuroco には source・版・対象・期待ダイジェスト・pluginId だけを渡す（秘密値・資格は渡さない）", async () => {
    const reg: Reg = { "1.0.0": { bytes: pack("1.0.0") } };
    const k = fakeKuroco(reg);
    const d = dir();
    const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET });
    const p = await dist.adopt({ pluginId: "demo", source: SRC as never });
    await dist.prepare(p);
    for (const c of k.log.prepare) assert.deepEqual(c.keys.filter((x) => x !== "expectedDigest"), ["pluginId", "source", "target", "version"]);
    assert.equal(k.log.prepare.at(-1)!.expectedDigest, sha(reg["1.0.0"]!.bytes));
    assert.ok(d);
  });

  it("公式の宣言の初回登録の後に準備が走る（bootstrap の prepare に配線）", async () => {
    const b = pack("1.0.0");
    const t = mk({ "1.0.0": { bytes: b } });
    const decl = { pluginId: "demo", enabled: true, source: SRC, pluginVersion: "1.0.0", contractVersion: "1.0.0",
      artifacts: [{ target: TARGET, artifactId: "bantou-demo-1.0.0.tgz", sha256: sha(b) }],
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
