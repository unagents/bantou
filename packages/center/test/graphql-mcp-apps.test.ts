// MCP Apps の GraphQL（schema-mcp-apps.ts / resolvers/mcp-apps.ts）を、本物の src/mcp-apps.ts と独立の fixture MCP server に通して確かめる。
// 名前と形は docs/design/mcp-apps-host.md 5 章、応答は契約の fixture（fixtures/mcp-apps/contract.json）に合わせる。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { graphql, type GraphQLSchema } from "graphql";
import type { GraphqlContext } from "../src/graphql/context.js";
import { buildSchema } from "../src/graphql/schema.js";
import { createMcpApps, type McpApps } from "../src/mcp-apps.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { COUNTER_URI, startFixture, type Fixture } from "./mcp-apps-fixture-server.js";

const contract = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "mcp-apps", "contract.json"), "utf8")) as {
  tools: { ok: { tools: unknown[]; serverName: string; serverVersion: string; httpStatus: number; status: string } };
};

const SECRET = "s3cret-value";
let fx: Fixture;
let authFx: Fixture;
let mcpApps: McpApps;
let schema: GraphQLSchema;

before(async () => {
  fx = await startFixture();
  authFx = await startFixture({ requireAuth: `Bearer ${SECRET}` });
  const data = {
    version: 1,
    common: {
      "fixture-apps": { transport: "http", url: fx.url, tools: { deny: ["denied_ui"] }, timeoutMs: 5000 },
      "fixture-stdio": { command: "node", args: ["server.js"] },
      "fixture-auth": { transport: "http", url: authFx.url, auth: { secret: "fixture-key" }, timeoutMs: 5000 },
      "fixture-noauth": { type: "http", url: authFx.url },
    },
    sessions: {},
  } as unknown as ConnectionsData;
  mcpApps = createMcpApps({ connections: () => data, secret: (n) => (n === "fixture-key" ? SECRET : undefined), log: () => {} });
  schema = buildSchema();
});

after(async () => {
  mcpApps.closeAll();
  await fx.close();
  await authFx.close();
});

type Res = { data?: Record<string, any> | null; errors?: readonly { message: string; extensions?: Record<string, unknown> }[] };

async function call(source: string, variableValues: Record<string, unknown> = {}, services: Record<string, unknown> = { mcpApps }): Promise<Res> {
  const r = await graphql({ schema, source, variableValues, contextValue: { services, launcher: false } as unknown as GraphqlContext });
  // 実行結果の object は prototype が無いので、比べる前に JSON を通す
  return JSON.parse(JSON.stringify(r)) as Res;
}

const TOOL = "name title description inputSchema uiResourceUri visibility allowed globalEntrypoint";

test("mcpAppTools: 契約の tools.ok と同じ形で返し、道具は呼ばない", async () => {
  const before = fx.calls.length;
  const r = await call(`query($t: McpAppTargetInput!){ mcpAppTools(target:$t){ status httpStatus serverName serverVersion configHash tools{ ${TOOL} } } }`, { t: { name: "fixture-apps" } });
  assert.equal(r.errors, undefined);
  const got = r.data!.mcpAppTools;
  const want = contract.tools.ok;
  assert.equal(got.status, want.status);
  assert.equal(got.httpStatus, want.httpStatus);
  assert.equal(got.serverName, want.serverName);
  assert.equal(got.serverVersion, want.serverVersion);
  assert.match(got.configHash, /^[0-9a-f]{32}$/);
  assert.deepEqual(got.tools, want.tools);
  assert.equal(fx.calls.length, before);
});

test("mcpAppTools: 失敗は status で返し、URL と鍵を応答に含めない", async () => {
  const q = `query($t: McpAppTargetInput!){ mcpAppTools(target:$t){ status httpStatus serverName configHash tools{ name } } }`;
  const stdio = await call(q, { t: { name: "fixture-stdio" } });
  assert.equal(stdio.data!.mcpAppTools.status, "UNSUPPORTED_TRANSPORT");
  const none = await call(q, { t: { name: "no-such" } });
  assert.equal(none.data!.mcpAppTools.status, "CONFIG_ERROR");
  const noauth = await call(q, { t: { name: "fixture-noauth" } });
  assert.equal(noauth.data!.mcpAppTools.status, "AUTH");
  const auth = await call(q, { t: { name: "fixture-auth" } });
  assert.equal(auth.data!.mcpAppTools.status, "OK");
  for (const r of [stdio, none, noauth, auth]) {
    const s = JSON.stringify(r);
    assert.ok(!s.includes(SECRET), "鍵が応答に出ている");
    assert.ok(!s.includes(authFx.url) && !s.includes(fx.url), "URL が応答に出ている");
  }
});

test("open → callTool → readResource → close の一連。VIEW は app に見えない道具を呼べない", async () => {
  const before = fx.calls.length;
  const o = await call(
    `mutation($t: McpAppTargetInput!){ mcpAppOpen(target:$t, toolName:"show_counter"){ status appSessionId configHash tool{ ${TOOL} } resource{ uri mimeType html meta } } }`,
    { t: { name: "fixture-apps" } },
  );
  assert.equal(o.errors, undefined);
  const open = o.data!.mcpAppOpen;
  assert.equal(open.status, "OK");
  assert.equal(open.resource.uri, COUNTER_URI);
  assert.equal(open.resource.mimeType, "text/html;profile=mcp-app");
  assert.ok(open.resource.html.length > 0);
  assert.equal(open.tool.name, "show_counter");
  assert.equal(fx.calls.length, before, "open は道具を呼ばない");
  const id = open.appSessionId as string;

  const c = `mutation($id: ID!, $n: String!, $o: McpAppCallOrigin!, $a: JSON){ mcpAppCallTool(appSessionId:$id, callId:"c1", name:$n, arguments:$a, origin:$o){ status result } }`;
  const user = await call(c, { id, n: "show_counter", o: "USER", a: {} });
  assert.equal(user.errors, undefined);
  assert.equal(user.data!.mcpAppCallTool.status, "OK");
  assert.ok(Array.isArray(user.data!.mcpAppCallTool.result.content));
  assert.equal(fx.calls.length, before + 1);
  assert.equal((await call(c, { id, n: "model_only", o: "VIEW" })).data!.mcpAppCallTool.status, "FORBIDDEN");
  assert.equal((await call(c, { id, n: "denied_ui", o: "USER" })).data!.mcpAppCallTool.status, "FORBIDDEN");
  assert.equal((await call(c, { id, n: "no_such_tool", o: "USER" })).data!.mcpAppCallTool.status, "NOT_FOUND");
  assert.equal(fx.calls.length, before + 1, "断った呼び出しは先へ送らない");

  const rd = await call(`mutation($id: ID!, $u: String!){ mcpAppReadResource(appSessionId:$id, uri:$u){ status result } }`, { id, u: COUNTER_URI });
  assert.equal(rd.data!.mcpAppReadResource.status, "OK");
  assert.equal(rd.data!.mcpAppReadResource.result.contents[0].uri, COUNTER_URI);

  assert.equal((await call(`mutation($id: ID!){ mcpAppCancel(appSessionId:$id, callId:"none") }`, { id })).data!.mcpAppCancel, false);
  assert.equal((await call(`mutation($id: ID!){ mcpAppClose(appSessionId:$id) }`, { id })).data!.mcpAppClose, true);
  assert.equal((await call(`mutation($id: ID!){ mcpAppClose(appSessionId:$id) }`, { id })).data!.mcpAppClose, false);
  assert.equal((await call(c, { id, n: "show_counter", o: "USER" })).data!.mcpAppCallTool.status, "CLOSED");
  assert.equal(fx.calls.length, before + 1);
});

test("mcpAppOpen: UI の無い道具は NO_UI、許可外は FORBIDDEN で、接続を残さない", async () => {
  const q = `mutation($t: McpAppTargetInput!, $n: String!){ mcpAppOpen(target:$t, toolName:$n){ status appSessionId resource{ uri } } }`;
  const size = mcpApps.size();
  for (const [n, status] of [["plain_echo", "NO_UI"], ["denied_ui", "FORBIDDEN"], ["bad_uri", "INVALID_URI"], ["bad_mime", "INVALID_RESOURCE"], ["no_such_tool", "NOT_FOUND"]] as const) {
    const r = await call(q, { t: { name: "fixture-apps" }, n });
    assert.equal(r.errors, undefined);
    assert.deepEqual(r.data!.mcpAppOpen, { status, appSessionId: null, resource: null }, n);
  }
  assert.equal(mcpApps.size(), size);
});

test("入力の誤りは BAD_USER_INPUT、mcpApps の無い center は OPERATION_FAILED", async () => {
  const q = `query($t: McpAppTargetInput!){ mcpAppTools(target:$t){ status } }`;
  const bad = await call(q, { t: { name: "fixture-apps", session: "a/b" } });
  assert.equal(bad.errors![0].extensions!.code, "BAD_USER_INPUT");
  const empty = await call(q, { t: { name: "" } });
  assert.equal(empty.errors![0].extensions!.code, "BAD_USER_INPUT");
  const none = await call(q, { t: { name: "fixture-apps" } }, {});
  assert.equal(none.errors![0].extensions!.code, "OPERATION_FAILED");
  const origin = await call(`mutation{ mcpAppCallTool(appSessionId:"x", callId:"1", name:"show_counter", origin: MODEL){ status } }`);
  assert.ok(origin.errors?.length, "契約に無い origin は schema が断る");
});
