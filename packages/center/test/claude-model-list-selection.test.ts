// #160: 実行時に取った Claude の一覧（default・fable・版つきの id）が、選択の検証・保存・起動の入力でそのまま通る事。
// 本物の claude は起こさない（取得の口は stub。agents の query の前に実行 file の口を外す）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, before, after, beforeEach } from "node:test";
import { buildClaudeStreamArgs, claudeCatalogFromInitialize } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { catalogFor, catalogRefreshIdle, refreshClaudeCatalog, resetCatalogsForTest, selectionSourceOf, setClaudeCatalogSource, setJaiModelsReaderForTest, CLAUDE_CATALOG_MIN_INTERVAL_MS } from "../src/agent-catalogs.js";
import { SessionModelError, describeStored, launchRefusal, pinStoredModel, resolveExplicit } from "../src/session-model.js";

// 実測（claude 2.1.357）の行の形。値は偽物
const ROWS = [
  { value: "default", resolvedModel: "claude-x-1", displayName: "Default (recommended)", description: "d" },
  { value: "opus", resolvedModel: "claude-o-1", displayName: "Opus", description: "d" },
  { value: "fable", resolvedModel: "claude-f-1", displayName: "Fable", description: "d" },
  { value: "sonnet", resolvedModel: "claude-s-1", displayName: "Sonnet", description: "d" },
  { value: "haiku", resolvedModel: "claude-h-1", displayName: "Haiku", description: "d" },
  { value: "claude-o-1[1m]", resolvedModel: "claude-o-1[1m]", displayName: "Opus 1 (1M context)", description: "d", overflow: true },
  { value: "claude-f-1", resolvedModel: "claude-f-1", displayName: "Fable 1", description: "d", overflow: true },
];
const IDS = ROWS.map((r) => r.value);
const ADDED = ["default", "fable", "claude-o-1[1m]", "claude-f-1"];

let dir = "";
let n = 0;
before(async () => { const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp"); await mkdir(base, { recursive: true }); dir = await mkdtemp(join(base, "claude-list-sel-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); resetCatalogsForTest(); });
beforeEach(() => { resetCatalogsForTest(); setJaiModelsReaderForTest(() => null); });

function ctx() {
  const d = join(dir, `c${++n}`);
  let i = 0;
  const store = createNamedAgentStore({ dir: d, defaultHomes: { claude: join(d, "hc"), codex: join(d, "hx") }, check: async () => ({ ok: true, version: "1", resolvedPath: "" }) as never, newId: () => `a-${++i}`, catalogOf: selectionSourceOf });
  return { services: { namedAgents: store } } as never;
}
const call = (name: string, c: unknown, args: Record<string, unknown>) => (mutationResolvers[name] as (p: unknown, a: unknown, c: unknown) => Promise<any>)(null, args, c);
const failCode = async (p: Promise<unknown>): Promise<string | undefined> => { try { await p; } catch (e) { return (e as { extensions?: { agentCode?: string } }).extensions?.agentCode; } return "NO_ERROR"; };

/** 取得を 1 回流す（stub）。ok=false は取得の失敗（固定の一覧 + extraError）。 */
async function fetchOnce(t: number, ok: boolean, logs: string[] = []): Promise<void> {
  setClaudeCatalogSource(() => "/x/claude");
  const fixed = claudeCatalogFromInitialize([]).catalog;
  const connect = (async () => (ok ? { catalog: claudeCatalogFromInitialize(ROWS).catalog } : { catalog: fixed, extraError: { code: "failed", message: "boom" } })) as never;
  refreshClaudeCatalog({ env: {}, now: () => t, log: (m) => logs.push(m), connect });
  await catalogRefreshIdle();
  setClaudeCatalogSource(null); // この後の query が本物を起こさない
}

test("取得の前（固定の一覧だけ）: 追加の id は unknown_model", async () => {
  assert.deepEqual(catalogFor("claude")!.models.map((m) => m.id), ["sonnet", "opus", "haiku"]);
  for (const id of ADDED) assert.throws(() => resolveExplicit("claude", id), (e) => e instanceof SessionModelError && e.code === "unknown_model", id);
  assert.equal(await failCode(call("createNamedAgent", ctx(), { name: "a", kind: "claude", defaultModelId: "fable" })), "unknown_model");
});

test("取得の後: agents の一覧に出て、default・fable・版つきの id を保存でき、起動の入力（--model）にそのまま載る", async () => {
  await fetchOnce(1000, true);
  const list = await (queryResolvers.agents as any)(null, {}, ctx());
  const claude = list.find((x: { id: string }) => x.id === "claude");
  assert.deepEqual(claude.models.map((m: { id: string }) => m.id), IDS);
  assert.equal(claude.models.find((m: { id: string }) => m.id === "fable").label, "Fable");
  assert.equal(claude.recommendedModelId, "sonnet");

  const c = ctx();
  // 項目なしの作成は推奨のまま（default に替わらない）
  assert.equal((await call("createNamedAgent", c, { name: "plain", kind: "claude" })).defaultModelId, "sonnet");
  let i = 0;
  for (const id of ADDED) {
    const a = await call("createNamedAgent", c, { name: `n${++i}`, kind: "claude", defaultModelId: id });
    assert.equal(a.defaultModelId, id);
    assert.equal(a.defaultModelUsable, true, id);
  }
  const a = await call("createNamedAgent", c, { name: "upd", kind: "claude", defaultModelId: "haiku" });
  assert.equal((await call("updateNamedAgent", c, { id: a.id, defaultModelId: "claude-o-1[1m]" })).defaultModelId, "claude-o-1[1m]");
  assert.equal((await call("updateNamedAgent", c, { id: a.id, name: "upd2" })).defaultModelId, "claude-o-1[1m]");
  assert.equal(await failCode(call("updateNamedAgent", c, { id: a.id, defaultModelId: "nope" })), "unknown_model");
  assert.equal(await failCode(call("createNamedAgent", c, { name: "x", kind: "claude", defaultModelId: "gpt-5.4" })), "unknown_model");

  // session の側: id → value の解決、起動の前の門、起動の引数
  for (const id of IDS) {
    const r = resolveExplicit("claude", id);
    assert.deepEqual({ id: r.id, value: r.value, listed: r.listed }, { id, value: id, listed: true });
    assert.equal(launchRefusal("claude", r.id, r.value), null, id);
    assert.equal(launchRefusal("claude", r.id, null), null, id);
    const args = buildClaudeStreamArgs({ model: r.value });
    assert.equal(args[args.indexOf("--model") + 1], id);
    const rec = { modelId: r.id, agentConfig: { model: r.value } };
    assert.equal(pinStoredModel("claude", rec), false, id); // 記録を書き換えない
  }
});

test("取得の失敗: 前の一覧のまま（選べる・保存できる）。一覧から消えた後は、値の在る記録は起動でき、id だけの記録は断る", async () => {
  await fetchOnce(1000, true);
  const logs: string[] = [];
  await fetchOnce(1000 + CLAUDE_CATALOG_MIN_INTERVAL_MS, false, logs);
  assert.ok(logs.some((l) => l.includes("boom")));
  assert.deepEqual(catalogFor("claude")!.models.map((m) => m.id), IDS);
  assert.equal(resolveExplicit("claude", "fable").value, "fable");
  assert.equal((await call("createNamedAgent", ctx(), { name: "a", kind: "claude", defaultModelId: "default" })).defaultModelId, "default");

  // center の再起動の直後など、一覧が固定の 3 件へ戻った時
  resetCatalogsForTest();
  assert.equal(describeStored("claude", "fable", "fable")!.listed, false);
  assert.equal(launchRefusal("claude", "fable", "fable"), null);
  assert.match(launchRefusal("claude", "fable", null)!, /一覧に無い/);
});
