import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openPluginCatalogStore } from "../src/plugin-catalog-store.ts";
import { createPluginCatalogAdmin, type PluginAdopter } from "../src/plugin-catalog-admin.ts";
import { bootstrapPluginCatalog } from "../src/plugin-catalog-bootstrap.ts";
import { createKurocoAgentLedger } from "../src/kuroco-port.ts";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import type { GraphqlContext } from "../src/graphql/context.js";

const tmp = (): string => mkdtempSync(join(process.cwd(), ".tmp-pca-"));
const src = { type: "https", url: "https://example.test/zeta/versions.json" };
const exec = (settings: Record<string, unknown> = {}) => ({ modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings });
const plugin = (id: string, source: unknown = src, settings: Record<string, unknown> = {}) => ({
  pluginId: id, enabled: true, source, pluginVersion: "1.0.0",
  artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc" }, artifactId: "plugin-1.2.3-linux-x64.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: exec(settings),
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
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://example.test/other/versions.json" } }), /別の配布元/);
      await t.store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://evil.test/zeta/versions.json" } }), /別の配布元/);
    } finally { t.done(); }
  });
  it("任意 URL・branch・秘密値・不正な pluginId を断る", async () => {
    const t = setup();
    try {
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "http://x.example/v.json" } }), /https/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://u:p@x.example/v.json" } }), /credentials/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://x.example/v.json?token=abc" } }), /query/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://x.example/v.json?" } }), /query/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "https", url: "https://x.example/v.json#" } }), /fragment/);
      await assert.rejects(t.admin.add({ pluginId: "zeta", source: { type: "npm", package: "@a/b" } }), /https/);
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

describe("採用待ちの保存", () => {
  const mk = (d: string, adopt?: PluginAdopter, extra: Record<string, unknown> = {}) =>
    createPluginCatalogAdmin({ store: openPluginCatalogStore({ file: join(d, "c.json") }), pendingFile: join(d, "p.json"), ...(adopt ? { adopt } : {}), ...extra });
  it("追加 → 再起動 → 待ちとして残り、再起動の後に採用の再試行で外れてカタログに入る", async () => {
    const d = tmp();
    try {
      const a1 = mk(d);
      await a1.add({ pluginId: "zeta", source: src });
      assert.equal(readFileSync(join(d, "c.json"), "utf8").includes("zeta"), false);
      const a2 = mk(d);
      const l = a2.list();
      assert.equal(l.revision, 0);
      assert.equal(l.plugins[0]!.pluginId, "zeta");
      assert.equal(l.plugins[0]!.state, "preparing");
      const a3 = mk(d, adopter);
      await a3.idle();
      assert.equal(a3.list().revision, 1);
      assert.equal(a3.list().plugins[0]!.state, "ready");
      assert.equal(JSON.parse(readFileSync(join(d, "p.json"), "utf8")).pending.length, 0);
      assert.equal(mk(d).list().plugins.length, 1);
    } finally { rmSync(d, { recursive: true }); }
  });
  it("失敗はバックオフで再試行され、失敗理由も保存される", async () => {
    const d = tmp();
    let n = 0;
    try {
      const a = mk(d, async (r) => { if (++n < 3) throw new Error("boom"); return plugin(r.pluginId, r.source) as never; }, { retryBaseMs: 5, retryMaxMs: 20 });
      await a.add({ pluginId: "zeta", source: src });
      await a.idle();
      assert.equal(a.list().plugins[0]!.state, "failed");
      assert.equal(JSON.parse(readFileSync(join(d, "p.json"), "utf8")).pending[0].error, "boom");
      for (let i = 0; i < 100 && a.list().revision === 0; i++) { await new Promise((r) => setTimeout(r, 10)); await a.idle(); }
      assert.equal(a.list().revision, 1);
      assert.equal(n, 3);
    } finally { rmSync(d, { recursive: true }); }
  });
  it("削除で待ちも消え、別の配布元は断る", async () => {
    const d = tmp();
    try {
      const a = mk(d);
      await a.add({ pluginId: "zeta", source: src });
      await assert.rejects(() => mk(d).add({ pluginId: "zeta", source: { type: "https", url: "https://example.test/other/versions.json" } }), /別の配布元/);
      await a.remove("zeta");
      assert.equal(mk(d).list().plugins.length, 0);
    } finally { rmSync(d, { recursive: true }); }
  });
  it("壊れた待ちの file は上書きしない", async () => {
    const d = tmp();
    try {
      writeFileSync(join(d, "p.json"), "{broken");
      const a = mk(d);
      await a.add({ pluginId: "zeta", source: src });
      assert.equal(readFileSync(join(d, "p.json"), "utf8"), "{broken");
    } finally { rmSync(d, { recursive: true }); }
  });
});

describe("管理者の操作は現行に対して変える部分だけを当てる（EP-B5d）", () => {
  const v2 = (over: Record<string, unknown> = {}) => ({ ...plugin("zeta"), pluginVersion: "2.0.0", ...over });
  it("検知の採用の後に setEnabled が古い版を書き戻さない", async () => {
    const t = setup();
    try {
      await t.store.mutate([{ op: "upsert", plugin: { ...plugin("zeta"), enabled: false } }]);
      void t.store.mutate([{ op: "upsert", plugin: v2({ enabled: false }) }]); // 待ちの間に新しい版が入る
      await t.admin.setEnabled("zeta", true);
      const p = t.store.snapshot().plugins[0]!;
      assert.equal(p.pluginVersion, "2.0.0");
      assert.equal(p.enabled, true);
    } finally { t.done(); }
  });
  it("検知の採用の後に setExecution が古い版を書き戻さず、execution だけ変える", async () => {
    const d = tmp();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    const admin = createPluginCatalogAdmin({ store, distribution: { ensure() {}, status: () => undefined as never, infoOf: () => ({ capabilities: { modes: [{ id: "worker", send: true }, { id: "interactive", send: true }], resume: false }, settings: { level: { type: "string" } } }) as never } });
    const t = { store, admin, done: () => rmSync(d, { recursive: true }) };
    try {
      await t.store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      void t.store.mutate([{ op: "upsert", plugin: v2() }]);
      await t.admin.setExecution("zeta", exec({ level: "high" }));
      const p = t.store.snapshot().plugins[0]!;
      assert.equal(p.pluginVersion, "2.0.0");
      assert.deepEqual(p.execution.settings, { level: "high" });
    } finally { t.done(); }
  });
  it("版が変わっていて新しい版の設定スキーマに合わなければ理由つきで断る", async () => {
    const d = tmp();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    const infoOf = (p: { pluginVersion: string }) => ({ capabilities: { modes: [{ id: "worker", send: true }, { id: "interactive", send: true }], resume: false }, settings: p.pluginVersion === "2.0.0" ? {} : { level: { type: "string" } } }) as never;
    const admin = createPluginCatalogAdmin({ store, distribution: { ensure() {}, status: () => undefined as never, infoOf } });
    try {
      await store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      void store.mutate([{ op: "upsert", plugin: v2() }]);
      await assert.rejects(admin.setExecution("zeta", exec({ level: "high" })), /新しい版の設定に合わない/);
      assert.deepEqual(store.snapshot().plugins[0]!.execution.settings, {});
    } finally { rmSync(d, { recursive: true }); }
  });
  it("版が変わっていて新しい版の manifest が読めなければ検証を飛ばさず理由つきで断る", async () => {
    const d = tmp();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    const admin = createPluginCatalogAdmin({ store, distribution: { ensure() {}, status: () => undefined as never, infoOf: () => null } });
    try {
      await store.mutate([{ op: "upsert", plugin: plugin("zeta") }]);
      void store.mutate([{ op: "upsert", plugin: v2() }]);
      await assert.rejects(admin.setExecution("zeta", exec({ level: "high" })), /manifest.*読め/);
      assert.deepEqual(store.snapshot().plugins[0]!.execution.settings, {});
    } finally { rmSync(d, { recursive: true }); }
  });
  it("adopt は同じ pluginId が既に在れば上書きしない", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const t = setup(async (r) => { await gate; return plugin(r.pluginId, r.source) as never; });
    try {
      await t.admin.add({ pluginId: "zeta", source: src });
      await t.store.mutate([{ op: "upsert", plugin: v2() }]); // 採用の完了前に先に入る
      release(); await t.admin.idle();
      assert.equal(t.store.snapshot().plugins[0]!.pluginVersion, "2.0.0");
      assert.equal(t.admin.list().plugins.length, 1);
    } finally { t.done(); }
  });
});

describe("利用側（Kuroco SDK）の台帳照会 agentModels（#83）", () => {
  const info = { models: [{ key: "Fast", value: "m-1" }, { key: "m-2", value: "m-2" }], defaultModel: "m-2" };
  function sdkOf(agents: () => Record<string, unknown>) {
    const calls: string[] = [];
    const sdk = {
      get agents() { calls.push("agents"); return agents(); },
      loadAgent: async () => { calls.push("loadAgent"); },
      createAgent: async () => { calls.push("createAgent"); return {}; },
    };
    return { sdk, calls };
  }
  it("SDK の AgentInfo をそのまま一覧に出す。照会は読むだけで、loadAgent・createAgent を呼ばず revision も変えない", async () => {
    const d = tmp();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    const { sdk, calls } = sdkOf(() => ({ zeta: info }));
    const admin = createPluginCatalogAdmin({ store, agentModels: createKurocoAgentLedger(sdk as never) });
    try {
      await store.mutate([{ op: "upsert", plugin: plugin("zeta") as never }, { op: "upsert", plugin: plugin("alpha") as never }]);
      const rev = store.snapshot().revision;
      const file = readFileSync(join(d, "c.json"), "utf8");
      const v = await (queryResolvers as any).agentPluginCatalog(null, {}, ctx(admin));
      const by = new Map<string, any>(v.plugins.map((p: any) => [p.pluginId, p]));
      assert.deepEqual(by.get("zeta").agentModels, info);
      assert.equal(by.get("alpha").agentModels, null); // 台帳に無い名前
      admin.list();
      assert.equal(store.snapshot().revision, rev);
      assert.equal(readFileSync(join(d, "c.json"), "utf8"), file);
      assert.ok(calls.length > 0 && calls.every((c) => c === "agents"), `呼ばれた口: ${calls.join(",")}`);
    } finally { rmSync(d, { recursive: true }); }
  });
  it("照会の口が無ければ null。照会が失敗しても一覧は止めず、その行を null にして log に出す", async () => {
    const d = tmp();
    const store = openPluginCatalogStore({ file: join(d, "c.json") });
    const logs: string[] = [];
    try {
      await store.mutate([{ op: "upsert", plugin: plugin("zeta") as never }]);
      assert.equal(createPluginCatalogAdmin({ store }).list().plugins[0]!.agentModels, null);
      const { sdk } = sdkOf(() => { throw new Error("manifest が壊れている"); });
      const l = createPluginCatalogAdmin({ store, agentModels: createKurocoAgentLedger(sdk as never), log: (m) => logs.push(m) }).list();
      assert.equal(l.plugins.length, 1);
      assert.equal(l.plugins[0]!.agentModels, null);
      assert.ok(logs.some((m) => /台帳照会に失敗（zeta）.*manifest が壊れている/.test(m)), logs.join(" | "));
    } finally { rmSync(d, { recursive: true }); }
  });
  it("採用待ち（準備中）の行は agentModels が null", async () => {
    const t = setup(() => new Promise(() => {}) as never);
    try {
      const v = await t.admin.add({ pluginId: "zeta", source: src });
      assert.equal(v.plugins[0]!.state, "preparing");
      assert.equal(v.plugins[0]!.agentModels, null);
    } finally { t.done(); }
  });
  it("登録・削除・再起動を通して台帳は読むだけ。再起動の後も同じ採用状態と agentModels を返し、照会は revision も file も変えない", async () => {
    const d = tmp();
    const file = join(d, "c.json");
    const { sdk, calls } = sdkOf(() => ({ zeta: info }));
    const boot = () => createPluginCatalogAdmin({ store: openPluginCatalogStore({ file }), pendingFile: join(d, "p.json"), adopt: adopter, agentModels: createKurocoAgentLedger(sdk as never) });
    const pick = (p: any) => ({ pluginId: p.pluginId, enabled: p.enabled, state: p.state, pluginVersion: p.pluginVersion, agentModels: p.agentModels });
    try {
      const a1 = boot();
      const v0 = await a1.add({ pluginId: "zeta", source: src });
      assert.equal(v0.plugins[0]!.agentModels, null);
      await a1.idle();
      const l1 = a1.list();
      assert.equal(l1.revision, 1);
      assert.deepEqual(l1.plugins[0]!.agentModels, info);
      const before = readFileSync(file, "utf8");
      const a2 = boot(); // 再起動
      const l2 = a2.list(); a2.list();
      assert.equal(l2.revision, 1);
      assert.deepEqual(l2.plugins.map(pick), l1.plugins.map(pick));
      assert.equal(readFileSync(file, "utf8"), before);
      const l3 = await a2.remove("zeta");
      assert.equal(l3.revision, 2);
      assert.deepEqual(l3.plugins, []);
      assert.ok(calls.length > 0 && calls.every((c) => c === "agents"), "呼ばれた口: " + calls.join(","));
    } finally { rmSync(d, { recursive: true }); }
  });
});
