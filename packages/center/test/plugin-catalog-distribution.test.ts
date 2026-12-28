// Center 自身の配置の準備（#83）。Kuroco の口は偽の実装（fake-kuroco.ts: URL → 配布物の表）。
// 採用（版の選択）と新しい版の検知は未対応（#91）なので、採用済みの項目を直接作って準備を確かめる。
// 公式 SDK の loadAgent が成功したら ready（配置・準備済み。実動の確認ではない）。loadAgent は登録名を返さないので、項目ごとの models（infoOf）は結べず null のまま（#91）。
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { targetMatches, settingValueProblem, type AgentInfo } from "../src/kuroco-port.ts";
import { AGENT, archive, fakeKuroco, sha, SRC, TARGET, type Reg } from "./fake-kuroco.ts";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin } from "../src/plugin-catalog-admin.ts";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { artifactUrl, createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-pcd-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };

/** 成果物の URL（配布元 SRC を基準にした相対の artifactId の解決先）。 */
const urlOf = (v: string, f = "a.tar.gz"): string => `https://example.test/demo/${v}/${f}`;
/** 採用済みのカタログ項目（既定: demo 1.0.0、成果物は TARGET 向けの 1 件、sha256 は sha("1.0.0")）。 */
const plug = (o: Record<string, unknown> = {}): CatalogPlugin => ({
  pluginId: "demo", enabled: true, source: SRC, pluginVersion: "1.0.0", contractVersion: "1.0.0",
  artifacts: [{ target: TARGET, artifactId: "1.0.0/a.tar.gz", sha256: sha("1.0.0") }],
  execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} }, ...o,
}) as never;
const REG = (agents: Record<string, AgentInfo> = { demo: AGENT }, bad = false): Reg => ({ [urlOf("1.0.0")]: archive("1.0.0", agents, bad) });

const mk = (reg: Reg, down = { v: false }) => {
  const d = dir();
  const k = fakeKuroco(reg, down);
  const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET });
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const admin = createPluginCatalogAdmin({ store, adopt: (r) => dist.adopt(r), distribution: dist });
  return { d, k, dist, store, admin };
};

describe("Center の配置の準備（公式 SDK の loadAgent・agents）", () => {
  it("準備: host に合う成果物を sha256 つきで loadAgent する。成功したら ready で、一覧も ready。登録名は結べないので models は無い", async () => {
    const t = mk(REG());
    await t.store.mutate([{ op: "upsert", plugin: plug() }]);
    assert.equal(t.admin.list().plugins[0]!.state, "preparing");
    await t.dist.prepare(plug());
    assert.deepEqual(t.k.log.load, [{ url: urlOf("1.0.0"), sha256: sha("1.0.0"), keys: ["sha256"] }]);
    const s = t.dist.status(plug())!;
    assert.equal(s.state, "ready");
    assert.equal(s.version, "1.0.0");
    assert.equal(s.error, null);
    assert.equal(t.dist.infoOf(plug()), null);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "ready");
    assert.ok(!e.lastError);
    assert.equal(e.models, null);
    assert.equal(e.settingsSchema, null);
  });

  it("GraphQL の一覧でも、準備できた項目は ready で、登録名を結べないので models は null", async () => {
    const t = mk(REG());
    await t.store.mutate([{ op: "upsert", plugin: plug() }]);
    await t.dist.prepare(plug());
    const g = (queryResolvers as any).agentPluginCatalog(null, {}, { services: { pluginCatalog: t.admin } } as unknown as GraphqlContext);
    assert.equal(g.plugins[0].state, "ready");
    assert.equal(g.plugins[0].models, null);
  });

  it("Kuroco には成果物の URL と sha256 だけを渡す（秘密値・資格は渡さない）", async () => {
    const t = mk(REG());
    await t.dist.prepare(plug());
    assert.equal(t.k.log.load.length, 1);
    for (const c of t.k.log.load) assert.deepEqual(c.keys, ["sha256"]);
  });

  it("状態は版ごと（別の版を聞かれたら出さない）", async () => {
    const t = mk(REG());
    await t.dist.prepare(plug());
    assert.equal(t.dist.status({ pluginId: "demo", pluginVersion: "9.9.9" }), undefined);
    assert.equal(t.dist.infoOf({ pluginId: "demo", pluginVersion: "9.9.9" }), null);
  });

  it("同じ項目の再準備は同じ URL の上書き load で、ready のまま", async () => {
    const t = mk(REG());
    await t.dist.prepare(plug());
    await t.dist.prepare(plug());
    assert.equal(t.k.log.load.length, 2);
    assert.equal(t.dist.status(plug())?.state, "ready");
    assert.equal(t.dist.infoOf(plug()), null);
  });

  it("検証に落ちる配布物・sha256 の不一致・取得できない・配布物が無い時は Kuroco の失敗の理由で failed になり、info は無い", async () => {
    const failed = async (t: ReturnType<typeof mk>, p: CatalogPlugin): Promise<void> => {
      await assert.rejects(t.dist.prepare(p));
      const s = t.dist.status(p)!;
      assert.equal(s.state, "failed");
      assert.ok(s.error);
      assert.equal(t.dist.infoOf(p), null);
    };
    await failed(mk(REG({ demo: AGENT }, true)), plug());
    await failed(mk(REG()), plug({ artifacts: [{ target: TARGET, artifactId: "1.0.0/a.tar.gz", sha256: "0".repeat(64) }] }));
    await failed(mk(REG(), { v: true }), plug());
    await failed(mk({}), plug());
  });

  it("失敗は一覧に failed と理由で出る", async () => {
    const t = mk(REG(), { v: true });
    await t.store.mutate([{ op: "upsert", plugin: plug() }]);
    await assert.rejects(t.dist.prepare(plug()));
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "failed");
    assert.ok(e.lastError);
    assert.equal(e.models, null);
  });

  it("対象の照合: libc・runtime の省略は不問、違えば合わない", () => {
    assert.ok(targetMatches(TARGET, { os: "linux", cpu: "x64" }));
    assert.ok(targetMatches(TARGET, { os: "linux", cpu: "x64", libc: "glibc", runtime: "bun" }));
    assert.ok(!targetMatches(TARGET, { os: "linux", cpu: "x64", libc: "musl" }));
    assert.ok(!targetMatches(TARGET, { os: "linux", cpu: "x64", runtime: "node" }));
    assert.ok(!targetMatches(TARGET, { os: "darwin", cpu: "arm64" }));
  });

  it("host に合う成果物が無い項目は配置しない（Kuroco を呼ばず、失敗と理由）", async () => {
    const t = mk(REG());
    const p = plug({ artifacts: [{ target: { os: "darwin", cpu: "arm64" }, artifactId: "1.0.0/a.tar.gz", sha256: sha("1.0.0") }] });
    await assert.rejects(t.dist.prepare(p), /合う成果物が無い/);
    assert.equal(t.k.log.load.length, 0);
    assert.equal(t.dist.status(p)?.state, "failed");
  });

  it("host に合う成果物が複数なら指定の多い方を選ぶ。同じ具体さで複数なら配置しない", async () => {
    const art = (target: unknown, f: string) => ({ target, artifactId: `1.0.0/${f}`, sha256: sha(f) });
    const generic = { os: "linux", cpu: "x64" }, withLibc = { os: "linux", cpu: "x64", libc: "glibc" }, both = { os: "linux", cpu: "x64", libc: "glibc", runtime: "bun" }, rt = { os: "linux", cpu: "x64", runtime: "bun" };
    const reg: Reg = { [urlOf("1.0.0", "g")]: archive("g"), [urlOf("1.0.0", "b")]: archive("b"), [urlOf("1.0.0", "l")]: archive("l"), [urlOf("1.0.0", "r")]: archive("r") };
    const a = mk(reg);
    await a.dist.prepare(plug({ artifacts: [art(generic, "g"), art(both, "b"), art(withLibc, "l")] }));
    assert.deepEqual(a.k.log.load.map((x) => x.url), [urlOf("1.0.0", "b")]);
    const b = mk(reg);
    await assert.rejects(b.dist.prepare(plug({ artifacts: [art(withLibc, "l"), art(rt, "r")] })), /同じ具体さで合う成果物が複数/);
    assert.equal(b.k.log.load.length, 0);
  });

  it("成果物の URL: 相対の artifactId は配布元の URL を基準に解決し、https の絶対 URL はそのまま", () => {
    assert.equal(artifactUrl(SRC as never, "1.0.0/a.tar.gz"), urlOf("1.0.0"));
    assert.equal(artifactUrl(SRC as never, "https://cdn.test/x/a.tar.gz"), "https://cdn.test/x/a.tar.gz");
  });

  it("取得の許可: 成果物の URL が項目の配布元と別の origin・別の port・http・userinfo つきなら Kuroco を呼ばず failed", async () => {
    for (const artifactId of ["https://cdn.test/x/a.tar.gz", "https://example.test:8443/demo/1.0.0/a.tar.gz", "http://example.test/demo/1.0.0/a.tar.gz", "https://user:pw@example.test/demo/1.0.0/a.tar.gz"]) {
      const t = mk({ ...REG(), [artifactId]: archive("1.0.0") });
      const p = plug({ artifacts: [{ target: TARGET, artifactId, sha256: sha("1.0.0") }] });
      await assert.rejects(t.dist.prepare(p), /許した配布元ではない/);
      assert.equal(t.k.log.load.length, 0, artifactId);
      assert.equal(t.dist.status(p)?.state, "failed");
      assert.equal(t.dist.infoOf(p), null);
    }
  });

  it("取得の許可: 配布元と同じ origin の https の絶対 URL は Kuroco に渡す", async () => {
    const t = mk(REG());
    const p = plug({ artifacts: [{ target: TARGET, artifactId: urlOf("1.0.0"), sha256: sha("1.0.0") }] });
    await t.dist.prepare(p);
    assert.deepEqual(t.k.log.load.map((x) => x.url), [urlOf("1.0.0")]);
  });

  it("取得の許可: 許す配布元の一覧（カタログの全項目の配布元）を渡すと、別項目の origin は Kuroco に渡し、未知の origin は拒否する。一覧が空なら全て拒否", async () => {
    const cdn = "https://cdn.test/x/a.tar.gz", unknown = "https://unknown.test/x/a.tar.gz";
    const run = async (artifactId: string, allowed: readonly string[]) => {
      const k = fakeKuroco({ ...REG(), [cdn]: archive("1.0.0"), [unknown]: archive("1.0.0") }, { v: false });
      const dist = createCenterPluginDistribution({ kuroco: k, target: TARGET, allowedSources: () => allowed });
      const p = plug({ artifacts: [{ target: TARGET, artifactId, sha256: sha("1.0.0") }] });
      return { k, dist, p };
    };
    const catalog = [(SRC as { url: string }).url, "https://cdn.test/other/versions.json"];
    const a = await run(cdn, catalog);
    await a.dist.prepare(a.p);
    assert.deepEqual(a.k.log.load.map((x) => x.url), [cdn]);
    const b = await run(unknown, catalog);
    await assert.rejects(b.dist.prepare(b.p), /許した配布元ではない/);
    assert.equal(b.k.log.load.length, 0);
    assert.equal(b.dist.status(b.p)?.state, "failed");
    const c = await run("1.0.0/a.tar.gz", []);
    await assert.rejects(c.dist.prepare(c.p), /許した配布元ではない/);
    assert.equal(c.k.log.load.length, 0);
  });

  it("登録名は推測しない: pluginId と同じ名前がある・増えた名前が 1 件・複数・0 件のどれでも、ready（配置済み）だが項目ごとの info は無い", async () => {
    for (const agents of [{ demo: AGENT, extra: AGENT }, { other: AGENT }, { a: AGENT, b: AGENT }, {}] as Record<string, AgentInfo>[]) {
      const t = mk(REG(agents));
      await t.dist.prepare(plug());
      assert.equal(t.dist.status(plug())?.state, "ready");
      assert.equal(t.dist.infoOf(plug()), null);
    }
  });

  it("別の配布元の agent が pluginId と同じ名前で登録済みでも、それを今回の配布物の agent として採らない", async () => {
    const otherUrl = "https://other.test/x/a.tar.gz";
    const t = mk({ [otherUrl]: archive("other", { demo: AGENT }), [urlOf("1.0.0")]: archive("1.0.0", { renamed: AGENT }) });
    await t.k.loadAgent(otherUrl, { sha256: sha("other") });
    assert.ok(t.k.agents.demo);
    await t.dist.prepare(plug());
    assert.equal(t.dist.status(plug())?.state, "ready");
    assert.equal(t.dist.infoOf(plug()), null);
  });

  it("settings の values: values 外の値は断る", () => {
    const d = { type: "string", values: ["a", "b"] } as const;
    assert.equal(settingValueProblem(d, "a"), null);
    assert.match(settingValueProblem(d, "c")!, /one of/);
  });

  it("採用（版の選択）は未対応（#91）: adopt は断り、追加は失敗（理由つき）でカタログに入らない", async () => {
    const t = mk(REG());
    await assert.rejects(t.dist.adopt({ pluginId: "demo", source: SRC as never }), /#91/);
    await t.admin.add({ pluginId: "demo", source: SRC });
    await t.admin.idle();
    assert.equal(t.store.snapshot().revision, 0);
    const e = t.admin.list().plugins[0]!;
    assert.equal(e.state, "failed");
    assert.match(e.lastError!, /#91/);
    assert.equal(t.k.log.load.length, 0);
  });

  it("新しい版の検知は未対応（#91）: discover は keep-current（理由つき）で、Kuroco を呼ばない", async () => {
    const t = mk(REG());
    const r = await t.dist.discover(plug());
    assert.equal(r.status, "keep-current");
    assert.match((r as { reason: string }).reason, /#91/);
    assert.equal(t.k.log.load.length, 0);
  });

  it("登録済みの全体: registeredAgents は Kuroco の agents を名前順で返し、一覧（GraphQL も）は実名とモデル・既定つきで出す。項目の models は null のまま", async () => {
    const t = mk(REG({ zed: AGENT, alpha: { models: [{ key: "s", value: "small" }], defaultModel: "s" } }));
    await t.store.mutate([{ op: "upsert", plugin: plug() }]);
    assert.deepEqual(t.admin.list().registeredAgents, []);
    await t.dist.prepare(plug());
    assert.deepEqual(t.dist.registeredAgents().map((a) => a.agentName), ["alpha", "zed"]);
    const want = [
      { agentName: "alpha", models: [{ id: "s", label: "small" }], defaultModelId: "s" },
      { agentName: "zed", models: [{ id: "m1", label: "model-one" }, { id: "m2", label: "model-two" }], defaultModelId: "m2" },
    ];
    assert.deepEqual(t.admin.list().registeredAgents, want);
    const g = (queryResolvers as any).agentPluginCatalog(null, {}, { services: { pluginCatalog: t.admin } } as unknown as GraphqlContext);
    assert.deepEqual(g.registeredAgents, want);
    assert.equal(g.plugins[0].models, null);
  });

  it("照会の口（registeredAgents）が無い distribution では、一覧の registeredAgents は null", async () => {
    const t = mk(REG());
    const admin = createPluginCatalogAdmin({ store: t.store, distribution: { ensure() {}, status: () => undefined as never, infoOf: () => null } });
    assert.equal(admin.list().registeredAgents, null);
  });

  it("公式の宣言の初回登録の後に準備が走る（bootstrap の prepare に配線）。準備できたら ready", async () => {
    const t = mk(REG());
    const h = bootstrapPluginCatalog({ file: join(t.d, "official.json"), declarations: [plug()], prepare: (p) => t.dist.prepare(p), backoffBaseMs: 10_000 });
    assert.equal(h.statuses()[0]!.state, "not-installed");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(t.k.log.load.length, 1);
    assert.equal(h.statuses()[0]!.state, "ready");
    assert.equal(t.dist.status({ pluginId: "demo", pluginVersion: "1.0.0" })?.state, "ready");
    assert.equal(t.dist.infoOf({ pluginId: "demo", pluginVersion: "1.0.0" }), null);
    h.close();
  });
});
