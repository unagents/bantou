// 保存した Kuroco の agent の GraphQL（#238。schema-kuroco-agents.ts・resolvers/kuroco-agents.ts）。
// 本物の schema（buildSchema）を graphql の execute で直接叩く（HTTP は起こさない）。store は本物（kuroco-agents.ts）、認証の照会も本物（readAgentAuth）で、その先の Kuroco は fixture。
// 画面を通らない呼び出し（この test は mutation を直接送る）でも、未認証の行が出来ない事を kuroco-agents.json で確かめる。
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { graphql, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { readAgentAuth } from "../src/kuroco-auth.ts";
import { createKurocoAgentStore, KUROCO_AGENTS_FILE } from "../src/kuroco-agents.ts";
import { WEB_ALLOWED_MUTATIONS } from "../../center-client/src/graphql-guard.ts";
import { AGENT } from "./fake-kuroco.ts";
import { NONE, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-gka-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const schema = buildSchema();

const CREATE = `mutation CreateKurocoAgent($name: String!, $agentName: String!, $modelKey: String) { createKurocoAgent(name: $name, agentName: $agentName, modelKey: $modelKey) { id name agentName modelKey createdAt } }`;
const LIST = `query KurocoAgents { kurocoAgents { id name agentName modelKey createdAt } }`;
const REMOVE = `mutation RemoveKurocoAgent($id: String!) { removeKurocoAgent(id: $id) }`;

function stage(agents: Record<string, unknown>, client?: GraphqlContext["client"]) {
  const d = join(ROOT, `t${n++}`);
  mkdirSync(d);
  let i = 0;
  const kurocoAgents = createKurocoAgentStore({
    dir: d,
    readAuth: (name) => readAgentAuth(agentsPort(agents), name),
    registered: () => Object.keys(agents).map((agentName) => ({ agentName, models: AGENT.models, defaultModel: AGENT.defaultModel })),
    otherNames: async () => ["claude"],
    now: () => new Date("2026-12-28T12:00:00.000Z"),
    newId: () => `k-${++i}`,
  });
  const run = (source: string, variableValues: Record<string, unknown> = {}, services: Partial<GraphqlServices> = { kurocoAgents }): Promise<ExecutionResult> =>
    graphql({ schema, source, variableValues, contextValue: { services: services as GraphqlServices, launcher: false, ...(client ? { client } : {}) } satisfies GraphqlContext });
  const file = join(d, KUROCO_AGENTS_FILE);
  return { run, file };
}
/** graphql の答えは prototype の無い object なので、比べる前に普通の object にする。 */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
const ext = (r: ExecutionResult) => r.errors?.[0]?.extensions as { code?: string; reason?: string; authState?: string } | undefined;

describe("mutation createKurocoAgent", () => {
  it("認証済み: 行が出来て一覧に出る。modelKey を省くと null", async () => {
    const s = stage({ demo: authAgent(OAUTH, "authenticated").info });
    const r = await s.run(CREATE, { name: "My Demo", agentName: "demo" });
    assert.equal(r.errors, undefined);
    const row = { id: "k-1", name: "My Demo", agentName: "demo", modelKey: null, createdAt: "2026-12-28T12:00:00.000Z" };
    assert.deepEqual(JSON.parse(JSON.stringify(r.data)), { createKurocoAgent: row });
    const r2 = await s.run(CREATE, { name: "Demo m1", agentName: "demo", modelKey: "m1" });
    assert.equal((r2.data as { createKurocoAgent: { modelKey: string } }).createKurocoAgent.modelKey, "m1");
    const l = await s.run(LIST);
    assert.deepEqual((l.data as { kurocoAgents: { name: string }[] }).kurocoAgents.map((a) => a.name), ["My Demo", "Demo m1"]);
  });

  it("認証不要（methods が空）: 行が出来る", async () => {
    const s = stage({ free: authAgent(NONE).info });
    assert.equal((await s.run(CREATE, { name: "Free", agentName: "free" })).errors, undefined);
  });

  for (const [name, info, state] of [
    ["未設定", authAgent(OAUTH, "unconfigured").info, "UNCONFIGURED"],
    ["期限切れ", authAgent(OAUTH, "expired").info, "EXPIRED"],
    ["無効", authAgent(OAUTH, "invalid").info, "INVALID"],
    ["auth の無い agent（公式 SDK 0.1.0-rc.2）", AGENT, "UNSUPPORTED"],
    ["宣言の無い plugin", authAgent(null, "authenticated").info, "UNSUPPORTED"],
    ["状態を読めない", authAgent(OAUTH, () => { throw new Error(SECRET); }).info, "STATUS_FAILED"],
  ] as const) {
    it(`${name}: 画面を通らない呼び出しでも断り（reason と authState つき）、行が出来ない`, async () => {
      const s = stage({ demo: info });
      const r = await s.run(CREATE, { name: "X", agentName: "demo" });
      assert.deepEqual(ext(r), { code: "OPERATION_FAILED", reason: "KUROCO_AUTH_REQUIRED", authState: state });
      assert.equal(r.data, null);
      assert.equal(existsSync(s.file), false);
      assert.deepEqual(plain((await s.run(LIST)).data), { kurocoAgents: [] });
      assert.ok(!JSON.stringify(r).includes(SECRET));
    });
  }

  it("登録されていない agent・名前つきの agent と同じ名前は OPERATION_FAILED（認証の理由は付かない）", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    for (const v of [{ name: "X", agentName: "ghost" }, { name: "claude", agentName: "demo" }]) {
      const r = await s.run(CREATE, v);
      assert.deepEqual(ext(r), { code: "OPERATION_FAILED" });
    }
    assert.equal(existsSync(s.file), false);
  });

  it("空・長すぎる入力は BAD_USER_INPUT で、store を呼ばない", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    for (const v of [{ name: "", agentName: "demo" }, { name: "X", agentName: "" }, { name: "X", agentName: "demo", modelKey: "" }, { name: "X", agentName: "y".repeat(201) }]) {
      assert.equal(ext(await s.run(CREATE, v))?.code, "BAD_USER_INPUT");
    }
    assert.equal(existsSync(s.file), false);
  });

  it("保存を扱えない center は OPERATION_FAILED", async () => {
    const s = stage({});
    assert.equal(ext(await s.run(CREATE, { name: "X", agentName: "demo" }, {}))?.code, "OPERATION_FAILED");
    assert.equal(ext(await s.run(LIST, {}, {}))?.code, "OPERATION_FAILED");
  });

  it("鍵の種類で分けない（desktop でない鍵でも、関門を通れば保存できる）", async () => {
    const s = stage({ demo: authAgent(NONE).info }, { kind: "web" } as GraphqlContext["client"]);
    assert.equal((await s.run(CREATE, { name: "W", agentName: "demo" })).errors, undefined);
  });
});

describe("mutation removeKurocoAgent", () => {
  it("在れば true で file から消え、無ければ false", async () => {
    const s = stage({ demo: authAgent(NONE).info });
    await s.run(CREATE, { name: "A", agentName: "demo" });
    assert.deepEqual(plain((await s.run(REMOVE, { id: "k-1" })).data), { removeKurocoAgent: true });
    assert.deepEqual(plain((await s.run(REMOVE, { id: "k-1" })).data), { removeKurocoAgent: false });
    assert.deepEqual((JSON.parse(readFileSync(s.file, "utf8")) as { agents: unknown[] }).agents, []);
  });
});

describe("schema と web の許可", () => {
  it("認証を実行・入力する項目は無い（保存の引数は name・agentName・modelKey だけ）", () => {
    const f = schema.getMutationType()!.getFields().createKurocoAgent!;
    assert.deepEqual(f.args.map((a) => a.name).sort(), ["agentName", "modelKey", "name"]);
  });
  it("web の許可の一覧に、名前つきの agent と同じく入っている", () => {
    for (const m of ["createKurocoAgent", "removeKurocoAgent"]) assert.ok(WEB_ALLOWED_MUTATIONS.includes(m), m);
  });
});
