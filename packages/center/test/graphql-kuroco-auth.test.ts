// Kuroco の agent ごとの認証の照会の GraphQL（#143。schema-kuroco-auth.ts・resolvers/kuroco-auth.ts）。
// 本物の schema（buildSchema）を graphql の execute で直接叩く（HTTP は起こさない）。Kuroco の口は fixture（fake-kuroco-auth.ts）。
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { graphql, type ExecutionResult } from "graphql";
import { buildSchema } from "../src/graphql/schema.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { readAgentAuth } from "../src/kuroco-auth.ts";
import { AGENT } from "./fake-kuroco.ts";
import { ALL, NONE, OAUTH, SECRET, agentsPort, authAgent } from "./fake-kuroco-auth.ts";

const schema = buildSchema();
const Q = `query KurocoAgentAuth($agentName: String!) { kurocoAgentAuth(agentName: $agentName) { agentName state methods { type id label } method expiresAt detail confirmable needsAuth } }`;

const ask = (services: Partial<GraphqlServices>, agentName: unknown, client?: GraphqlContext["client"]): Promise<ExecutionResult> =>
  graphql({ schema, source: Q, variableValues: { agentName }, contextValue: { services: services as GraphqlServices, launcher: false, ...(client ? { client } : {}) } satisfies GraphqlContext });

const withAgents = (agents: Record<string, unknown>): Partial<GraphqlServices> => ({ kurocoAuth: (n) => readAgentAuth(agentsPort(agents), n) });

describe("query kurocoAgentAuth", () => {
  it("方式は GraphQL の enum（FORM・OAUTH・DEVICE_CODE）で、宣言の順に出る", async () => {
    const r = await ask(withAgents({ demo: authAgent(ALL, "unconfigured").info }), "demo");
    assert.equal(r.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(r.data)), {
      kurocoAgentAuth: {
        agentName: "demo", state: "UNCONFIGURED", method: null, expiresAt: null, detail: null, confirmable: false, needsAuth: true,
        methods: [{ type: "OAUTH", id: "browser", label: "ブラウザでログイン" }, { type: "DEVICE_CODE", id: "device", label: "デバイスコード" }, { type: "FORM", id: "api-key", label: "API キー" }],
      },
    });
  });

  it("認証済みは confirmable、auth の無い agent は UNSUPPORTED、登録名が無ければ UNKNOWN_AGENT（どれも失敗にしない）", async () => {
    const s = withAgents({ ok: authAgent(OAUTH, "authenticated").info, legacy: AGENT, undeclared: authAgent(null).info });
    const pick = async (n: string) => { const r = await ask(s, n); assert.equal(r.errors, undefined); const v = (r.data as { kurocoAgentAuth: { state: string; confirmable: boolean; needsAuth: boolean } }).kurocoAgentAuth; return [v.state, v.confirmable, v.needsAuth]; };
    assert.deepEqual(await pick("ok"), ["AUTHENTICATED", true, false]);
    assert.deepEqual(await pick("legacy"), ["UNSUPPORTED", false, false]);
    assert.deepEqual(await pick("undeclared"), ["UNSUPPORTED", false, false]);
    assert.deepEqual(await pick("ghost"), ["UNKNOWN_AGENT", false, false]);
  });

  it("status() の失敗は STATUS_FAILED の答えになり、error の本文（秘密に見立てた語）は答えに出ない", async () => {
    const r = await ask(withAgents({ demo: authAgent(OAUTH, () => { throw new Error(SECRET); }).info }), "demo");
    assert.equal(r.errors, undefined);
    assert.equal((r.data as { kurocoAgentAuth: { state: string } }).kurocoAgentAuth.state, "STATUS_FAILED");
    assert.ok(!JSON.stringify(r).includes(SECRET));
  });

  it("鍵の種類で分けない（desktop でない鍵でも読める）", async () => {
    const r = await ask(withAgents({ ok: authAgent(NONE).info }), "ok", { kind: "web" } as GraphqlContext["client"]);
    assert.equal(r.errors, undefined);
    assert.equal((r.data as { kurocoAgentAuth: { state: string } }).kurocoAgentAuth.state, "NOT_REQUIRED");
  });

  it("Kuroco の口が無い center は OPERATION_FAILED", async () => {
    const r = await ask({}, "demo");
    assert.equal(r.errors?.[0]?.extensions?.code, "OPERATION_FAILED");
  });

  it("空・長すぎる登録名は BAD_USER_INPUT で、service を呼ばない", async () => {
    let calls = 0;
    const s: Partial<GraphqlServices> = { kurocoAuth: async (n) => { calls++; return readAgentAuth(agentsPort({}), n); } };
    for (const n of ["", "x".repeat(201)]) {
      const r = await ask(s, n);
      assert.equal(r.errors?.[0]?.extensions?.code, "BAD_USER_INPUT");
    }
    assert.equal(calls, 0);
  });

  it("認証を実行・入力する mutation は schema に無い", () => {
    const names = Object.keys(schema.getMutationType()?.getFields() ?? {});
    assert.deepEqual(names.filter((n) => /kuroco.*auth|auth.*kuroco/i.test(n)), []);
  });
});
