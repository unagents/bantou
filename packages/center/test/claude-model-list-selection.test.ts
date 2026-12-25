// #160: Claude のモデルは固定の定義（models.json）だけ。選ぶ一覧は版つきの実 ID、通称・default は保存済みの値を解くためだけに残る。
// その id が、選択の検証・保存・起動の入力でそのまま通る事。claude 本体は起こさない（取得の口は無い）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, before, after, beforeEach } from "node:test";
import { buildClaudeStreamArgs } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { catalogFor, resetCatalogsForTest, selectionSourceOf, setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { SessionModelError, describeStored, launchRefusal, pinStoredModel, resolveExplicit } from "../src/session-model.js";

const VERSIONED = [
  "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
  "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6",
  "claude-haiku-5-5", "claude-haiku-4-5-20251001",
];
const LEGACY = ["sonnet", "opus", "haiku", "fable", "default"];
const IDS = [...VERSIONED, ...LEGACY];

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

test("agents の一覧: 版つきの実 ID の 15 件だけ（通称・default は出ない）。catalog には通称・default も残る", async () => {
  const list = await (queryResolvers.agents as any)(null, {}, ctx());
  const claude = list.find((x: { id: string }) => x.id === "claude");
  assert.deepEqual(claude.models.map((m: { id: string }) => m.id), VERSIONED);
  assert.equal(claude.models.find((m: { id: string }) => m.id === "claude-fable-5-2").label, "Fable 5.2");
  assert.equal(claude.recommendedModelId, null);
  assert.equal(claude.catalogAvailable, true);
  assert.deepEqual(catalogFor("claude")!.models.map((m) => m.id), IDS);
  assert.equal(catalogFor("claude")!.recommendedModelId, "sonnet");
});

test("保存と起動: 版つきの id・通称・default を保存でき、起動の入力（--model）にそのまま載る。一覧に無い id は unknown_model", async () => {
  const c = ctx();
  // 項目なしの作成は推奨のまま
  assert.equal((await call("createNamedAgent", c, { name: "plain", kind: "claude" })).defaultModelId, "sonnet");
  let i = 0;
  for (const id of IDS) {
    const a = await call("createNamedAgent", c, { name: `n${++i}`, kind: "claude", defaultModelId: id });
    assert.equal(a.defaultModelId, id);
    assert.equal(a.defaultModelUsable, true, id);
  }
  const a = await call("createNamedAgent", c, { name: "upd", kind: "claude", defaultModelId: "haiku" });
  assert.equal((await call("updateNamedAgent", c, { id: a.id, defaultModelId: "claude-opus-5-6" })).defaultModelId, "claude-opus-5-6");
  assert.equal((await call("updateNamedAgent", c, { id: a.id, name: "upd2" })).defaultModelId, "claude-opus-5-6");
  assert.equal(await failCode(call("updateNamedAgent", c, { id: a.id, defaultModelId: "nope" })), "unknown_model");
  assert.equal(await failCode(call("createNamedAgent", c, { name: "x", kind: "claude", defaultModelId: "gpt-5.4" })), "unknown_model");
  assert.throws(() => resolveExplicit("claude", "claude-nope-9"), (e) => e instanceof SessionModelError && e.code === "unknown_model");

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

test("一覧に無い保存済みの値: 値の在る記録は起動でき、id だけの記録は断る", () => {
  assert.equal(describeStored("claude", "claude-old-1", "claude-old-1")!.listed, false);
  assert.equal(launchRefusal("claude", "claude-old-1", "claude-old-1"), null);
  assert.match(launchRefusal("claude", "claude-old-1", null)!, /一覧に無い/);
});
