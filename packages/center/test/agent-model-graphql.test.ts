// AP10-2: GraphQL の defaultModelId（古い client の補い・error の code・既定を外せない・catalog の一覧）
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, before, after } from "node:test";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { selectionSourceOf, catalogFor, setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { modelForCreate, modelForUpdate } from "../src/agent-model-input.js";

let dir = "";
let n = 0;
before(async () => { const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp"); await mkdir(base, { recursive: true }); dir = await mkdtemp(join(base, "agent-model-gql-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても結果が変わらない様、無い物として固定する
before(() => { setJaiModelsReaderForTest(() => null); });
after(() => { setJaiModelsReaderForTest(null); });

function ctx() {
  const d = join(dir, `c${++n}`);
  let i = 0;
  const store = createNamedAgentStore({ dir: d, defaultHomes: { claude: join(d, "hc"), codex: join(d, "hx") }, check: async () => ({ ok: true, version: "1", resolvedPath: "" }) as never, newId: () => `a-${++i}`, catalogOf: selectionSourceOf });
  return { services: { namedAgents: store } } as never;
}
const call = (name: string, c: unknown, args: Record<string, unknown>) => (mutationResolvers[name] as (p: unknown, a: unknown, c: unknown) => Promise<any>)(null, args, c);
const failCode = async (p: Promise<unknown>): Promise<string | undefined> => { try { await p; } catch (e) { return (e as { extensions?: { agentCode?: string; code?: string } }).extensions?.agentCode; } return "NO_ERROR"; };

test("古い client（項目なし）: 作成は plugin の推奨、編集は今の値を保つ（未定の行は推奨）", async () => {
  const c = ctx();
  const a = await call("createNamedAgent", c, { name: "w", kind: "claude" });
  assert.equal(a.defaultModelId, catalogFor("claude")!.recommendedModelId);
  const x = await call("createNamedAgent", c, { name: "x", kind: "codex", path: null, color: null });
  assert.equal(x.defaultModelId, catalogFor("codex")!.recommendedModelId);
  const opus = await call("updateNamedAgent", c, { id: a.id, defaultModelId: "opus" });
  assert.equal(opus.defaultModelId, "opus");
  const renamed = await call("updateNamedAgent", c, { id: a.id, name: "w2" });
  assert.equal(renamed.defaultModelId, "opus"); // 項目なし = 今の値を保つ
  // 未定の行（項目なし）は推奨
  assert.equal(modelForUpdate("claude", undefined, {}), "sonnet");
});

test("項目が在って null・空文字・catalog に無い値・別の plugin の値は、補わず断る（code 付き）", async () => {
  const c = ctx();
  assert.equal(await failCode(call("createNamedAgent", c, { name: "a", kind: "claude", defaultModelId: null })), "model_required");
  assert.equal(await failCode(call("createNamedAgent", c, { name: "a", kind: "claude", defaultModelId: "" })), "model_required");
  assert.equal(await failCode(call("createNamedAgent", c, { name: "a", kind: "claude", defaultModelId: "nope" })), "unknown_model");
  assert.equal(await failCode(call("createNamedAgent", c, { name: "a", kind: "claude", defaultModelId: "gpt-5.4" })), "unknown_model");
  const a = await call("createNamedAgent", c, { name: "ok", kind: "claude", defaultModelId: "haiku" });
  assert.equal(a.defaultModelId, "haiku");
  assert.equal(await failCode(call("updateNamedAgent", c, { id: a.id, defaultModelId: null })), "model_required");
  assert.equal(await failCode(call("updateNamedAgent", c, { id: a.id, defaultModelId: "  " })), "model_required");
  assert.equal(await failCode(call("updateNamedAgent", c, { id: a.id, defaultModelId: "zzz" })), "unknown_model");
  assert.equal((await call("updateNamedAgent", c, { id: a.id, name: "kept" })).defaultModelId, "haiku");
});

test("catalog の無い種類（JAI で SDK なし）の作成は catalog_unavailable（補いでも・明示でも）", async () => {
  assert.throws(() => modelForCreate("jai", {}), { code: "catalog_unavailable" });
  assert.equal(await failCode(call("createNamedAgent", ctx(), { name: "j", kind: "jai" })), "catalog_unavailable");
  assert.equal(await failCode(call("createNamedAgent", ctx(), { name: "j", kind: "jai", defaultModelId: "x" })), "catalog_unavailable");
});

test("setDefaultAgent(null) は 0 件の時だけ。行が在る間は default_required", async () => {
  const c = ctx();
  assert.deepEqual(await call("setDefaultAgent", c, { agentId: null }), []);
  const a = await call("createNamedAgent", c, { name: "w", kind: "claude" });
  assert.equal(await failCode(call("setDefaultAgent", c, { agentId: null })), "default_required");
  assert.equal((await (queryResolvers.defaultAgentId as any)(null, {}, c)), a.id);
});

test("agents の一覧: 種類ごとの models・推奨・catalogAvailable", async () => {
  const list = await (queryResolvers.agents as any)(null, {}, ctx());
  const claude = list.find((x: { id: string }) => x.id === "claude");
  // 選ぶ一覧は版つきの実 ID だけ（固定の定義。通称・default は出さない。#160）
  assert.equal(claude.models.length, 15);
  assert.ok(claude.models.every((m: { id: string }) => m.id.startsWith("claude-")));
  assert.deepEqual(Object.keys(claude.models[0]).sort(), ["id", "label"]);
  assert.equal(claude.recommendedModelId, null);
  assert.equal(claude.catalogAvailable, true);
  const jai = list.find((x: { id: string }) => x.id === "jai");
  if (jai) { assert.equal(jai.catalogAvailable, false); assert.deepEqual(jai.models, []); assert.equal(jai.recommendedModelId, null); assert.ok(jai.catalogReason); }
});

test("#10: id が catalog に無い定義は defaultModelUsable=false で、モデルを触らない編集（名前・色）は通り id は残る。未定の行は catalog が在れば推奨で埋め、無ければ未定のまま", async () => {
  const c = ctx();
  const d = join(dir, `c${n}`);
  await mkdir(d, { recursive: true });
  const row = (id: string, o: object) => ({ id, name: id, kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", ...o });
  await writeFile(join(d, "agents.json"), JSON.stringify({ version: 2, agents: [row("gone", { defaultModelId: "retired" }), row("blank", {}), row("j", { kind: "jai" }), row("fine", { defaultModelId: "haiku" })], defaultAgentId: "gone" }));
  const list = await (queryResolvers.namedAgents as any)(null, {}, c);
  const by = (id: string) => list.find((x: { id: string }) => x.id === id);
  assert.equal(by("gone").defaultModelUsable, false);
  assert.equal(by("gone").defaultModelId, "retired"); // 別の物に替えない
  assert.equal(by("blank").defaultModelUsable, null);
  assert.equal(by("fine").defaultModelUsable, true);
  const r = await call("updateNamedAgent", c, { id: "gone", name: "renamed", color: "rose" });
  assert.equal(r.name, "renamed");
  assert.equal(r.defaultModelId, "retired");
  assert.equal(r.defaultModelUsable, false);
  assert.equal(await failCode(call("updateNamedAgent", c, { id: "gone", defaultModelId: "zzz" })), "unknown_model");
  const b = await call("updateNamedAgent", c, { id: "blank", name: "b2" });
  assert.equal(b.defaultModelId, catalogFor("claude")!.recommendedModelId);
  const j = await call("updateNamedAgent", c, { id: "j", name: "j2" });
  assert.equal(j.defaultModelId, null);
  assert.equal(j.defaultModelUsable, null);
});
