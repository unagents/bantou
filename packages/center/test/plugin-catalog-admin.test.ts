import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin, type PluginAdopter } from "../src/plugin-catalog-admin.ts";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import type { GraphqlContext } from "../src/graphql/context.js";
import { graphqlRefusal } from "../../center-client/src/graphql-guard.ts";

const tmp = (): string => mkdtempSync(join(process.cwd(), ".tmp-pca-"));
const src = { type: "release", provider: "github", repo: "Acme/Zeta" };
const exec = (settings: Record<string, unknown> = {}) => ({ modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings });
const plugin = (id: string, source: unknown = src, settings: Record<string, unknown> = {}) => ({
  pluginId: id, enabled: true, source, pluginVersion: "1.0.0",
  artifacts: [{ target: "linux-x64-gnu", artifactId: "a.tgz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: exec(settings),
});
const adopter: PluginAdopter = async (r) => plugin(r.pluginId, r.source) as never;

function setup(adopt?: PluginAdopter) {
  const d = tmp();
  const store = openPluginCatalogStore({ file: join(d, "c.json") });
  const admin = createPluginCatalogAdmin({ store, ...(adopt ? { adopt } : {}) });
  return { d, store, admin, done: () => rmSync(d, { recursive: true }) };
}
const ctx = (admin: unknown, client?: { kind: string; id: string }) => ({ services: { pluginCatalog: admin }, launcher: false, ...(client ? { client } : {}) }) as unknown as GraphqlContext;
const call = (name: string, args: Record<string, unknown>, c: GraphqlContext) => (mutationResolvers as any)[name](null, args, c);

describe("plugin catalog admin", () => {
  it("追加は準備中として受け、採用の関数で revision 1 になる", async () => {
    const t = setup(adopter);
    try {
      const v = await t.admin.add({ pluginId: "zeta", source: src });
      assert.equal(v.revision, 0);
      assert.equal(v.plugins[0]!.state, "preparing");
      await t.admin.idle();
      const l = t.admin.list();
      assert.equal(l.revision, 1);
      assert.equal(l.plugins[0]!.state, "ready");
      assert.equal(l.plugins[0]!.pluginVersion, "1.0.0");
    } finally { t.done(); }
  });
  it("採用の関数が無ければ準備中のまま、失敗は理由つき、同じ配布元で再試行できる", async () => {
    const t = setup();
    try {
      await t.admin.add({ pluginId: "zeta", source: src });
      assert.equal(t.admin.list().plugins[0]!.state, "preparing");
    } finally { t.done(); }
    let n = 0;
    const t2 = setup(async (r) => { if (n++ === 0) throw new Error("取得できない"); return plugin(r.pluginId, r.source) as never; });
    try {
      await t2.admin.add({ pluginId: "zeta", source: src }); await t2.admin.idle();
      assert.equal(t2.admin.list().plugins[0]!.state, "failed");
      assert.equal(t2.admin.list().plugins[0]!.lastError, "取得できない");
      await t2.admin.add({ pluginId: "zeta", source: src }); await t2.admin.idle();
      assert.equal(t2.admin.list().plugins[0]!.state, "ready");
    } finally { t2.done(); }
  });
  it("同じ pluginId の別の配布元は断る（準備中も採用後も）", async () => {
    const t = setup();
    try {
      await t.admin.add({ pluginId: "zeta", source: src });
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "npm", registry: "npmjs", package: "@acme/zeta" } }), /別の配布元/);
      await t.store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "release", provider: "github", repo: "Evil/Zeta" } }), /別の配布元/);
    } finally { t.done(); }
  });
  it("任意 URL・branch・秘密値・不正な pluginId を断る", async () => {
    const t = setup();
    try {
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { ...src, url: "https://x.example/a.tgz" } }), /URL/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { ...src, branch: "main" } }), /branch/);
      await assert.rejects(t.admin.add({ pluginId: "Bad Id", source: src }), /pluginId/);
      await t.store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      await assert.rejects(t.admin.setExecution("zeta", exec({ apiToken: "x" })), /secret/);
      await assert.rejects(t.admin.setExecution("zeta", exec({ note: "sk-" + "a".repeat(30) })), /secret/);
      await assert.rejects(t.admin.setExecution("zeta", { ...exec(), env: { A: "1" } }), /env/);
      assert.equal(t.admin.list().revision, 1);
    } finally { t.done(); }
  });
  it("有効・無効・実行設定・削除で revision が進み、同一内容では進まない", async () => {
    const t = setup();
    try {
      await t.store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      assert.equal(t.admin.list().revision, 1);
      assert.equal((await t.admin.setEnabled("zeta", true)).revision, 1);
      assert.equal((await t.admin.setEnabled("zeta", false)).revision, 2);
      assert.equal((await t.admin.setEnabled("zeta", false)).revision, 2);
      assert.equal((await t.admin.setEnabled("zeta", true)).revision, 3);
      assert.equal((await t.admin.setExecution("zeta", exec())).revision, 3);
      const v = await t.admin.setExecution("zeta", exec({ level: "high" }));
      assert.equal(v.revision, 4);
      assert.equal(v.plugins[0]!.pluginVersion, "1.0.0"); // 同じ版のまま
      assert.equal((await t.admin.remove("zeta")).revision, 5);
      assert.deepEqual(t.admin.list().plugins, []);
      await assert.rejects(t.admin.remove("zeta"), /未登録/);
    } finally { t.done(); }
  });
  it("書き込みは desktop 種だけ（mcp 種・鍵無しは FORBIDDEN）。読みは鍵を問わない", async () => {
    const t = setup(adopter);
    try {
      for (const c of [ctx(t.admin), ctx(t.admin, { kind: "mcp", id: "m" })]) {
        for (const [n, a] of [["addAgentPlugin", { pluginId: "zeta", source: src }], ["setAgentPluginEnabled", { pluginId: "zeta", enabled: false }], ["removeAgentPlugin", { pluginId: "zeta" }], ["setAgentPluginExecution", { pluginId: "zeta", execution: exec() }]] as const) {
          await assert.rejects(call(n, a, c), (e: any) => e.extensions?.code === "FORBIDDEN");
        }
      }
      assert.equal(t.admin.list().plugins.length, 0);
      const d = ctx(t.admin, { kind: "desktop", id: "d" });
      const r = await call("addAgentPlugin", { pluginId: "zeta", source: src }, d);
      assert.equal(r.plugins[0].pluginId, "zeta");
      await assert.rejects(call("addAgentPlugin", { pluginId: "zeta", source: { ...src, branch: "x" } }, d), (e: any) => e.extensions?.code === "BAD_USER_INPUT");
      await t.admin.idle();
      assert.equal((queryResolvers as any).agentPluginCatalog(null, {}, ctx(t.admin, { kind: "mcp", id: "m" })).revision, 1);
    } finally { t.done(); }
  });
  it("Web の許可表に新しい mutation が在る", () => {
    for (const n of ["addAgentPlugin", "setAgentPluginEnabled", "removeAgentPlugin", "setAgentPluginExecution"]) {
      assert.equal(graphqlRefusal(JSON.stringify({ query: `mutation { ${n}(pluginId: "a") { revision } }` })), undefined, n);
    }
    assert.equal(graphqlRefusal(JSON.stringify({ query: `mutation { addAgentPluginX(pluginId: "a") { revision } }` }))?.status, 403);
  });
});

describe("前の見直しの直し", () => {
  const decl = plugin("zeta") as never;
  it("(a) file が在っても revision 0 で宣言が在れば初回登録する（catalogId は引き継ぐ）", () => {
    const d = tmp();
    try {
      const file = join(d, "c.json");
      openPluginCatalogStore({ file, newCatalogId: () => "c-fixed" });
      const h = bootstrapPluginCatalog({ file, declarations: [decl], prepare: async () => {}, setTimer: () => 0, clearTimer: () => {} });
      assert.equal(h.store!.snapshot().revision, 1);
      assert.equal(h.store!.snapshot().catalogId, "c-fixed");
      h.close();
      const h2 = bootstrapPluginCatalog({ file, declarations: [decl], setTimer: () => 0, clearTimer: () => {} });
      assert.equal(h2.store!.snapshot().revision, 1); // 在れば足し直さない
      h2.close();
    } finally { rmSync(d, { recursive: true }); }
  });
  it("(b) 履歴の changes の項目の形が壊れていたら履歴を捨て、read は完全版", async () => {
    const d = tmp();
    try {
      const file = join(d, "c.json");
      const s = openPluginCatalogStore({ file });
      await s.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      await s.mutate([{ op: "disable", pluginId: "zeta" }]);
      const o = JSON.parse(readFileSync(file, "utf8"));
      o.history[1].changes = [{ op: "bogus", pluginId: 1 }];
      writeFileSync(file, JSON.stringify(o));
      const s2 = openPluginCatalogStore({ file });
      assert.equal(s2.read({ catalogId: s2.snapshot().catalogId, revision: 1 }).kind, "snapshot");
    } finally { rmSync(d, { recursive: true }); }
  });
});
