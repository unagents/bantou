// Web の利用者に許す設定用の MCP App の境界（docs/design/mcp-apps-web-settings.md 4 章）。
// 本物の src/mcp-apps.ts・GraphQL の schema・HTTP の handler を、独立の fixture MCP server に通して確かめる。
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { graphql } from "graphql";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { buildSchema } from "../src/graphql/schema.js";
import { createGraphqlHandler } from "../src/graphql/server.js";
import { startHttpServer, type HttpHandle } from "../src/http.js";
import { uiBase, WEB_ORIGIN_HEADER, WEB_SUBJECT_HEADER, webOriginOf, webSubjectOf, type McpAppCaller } from "../src/mcp-app-settings.js";
import { createMcpApps, MAX_GIVEN_FORMS, McpAppCapacityError, type McpAppCallOrigin, type McpApps, type McpAppsDeps } from "../src/mcp-apps.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { startFixture, type Fixture, type FixtureOptions } from "./mcp-apps-fixture-server.js";

const LIST = "ui://web/list.html";
const SETUP = "ui://web/setup.html";
const OTHER = "ui://web/other.html";
const SUB_A = "a".repeat(64);
const SUB_B = "b".repeat(64);
const A: McpAppCaller = { key: "key-1", subject: SUB_A };
const INTRUDERS: Array<[string, McpAppCaller | undefined]> = [
  ["別の利用者", { key: "key-1", subject: SUB_B }],
  ["別の鍵", { key: "key-2", subject: SUB_A }],
  ["Desktop", undefined],
  ["識別が不正", { key: "key-1", subject: null }],
  ["鍵の識別が無い", { key: null, subject: SUB_A }],
];

const tool = (name: string, ui: Record<string, unknown>) => ({ name, inputSchema: { type: "object" }, _meta: { ui } });
const entry = (name: string, resourceUri = LIST, more: Record<string, unknown> = {}) => tool(name, { resourceUri, entrypoints: [{ type: "global" }], ...more });
const link = (...uris: string[]) => ({ content: [{ type: "text", text: "ok" }, ...uris.map((uri) => ({ type: "resource_link", uri, name: uri }))] });

const TOOLS = [
  entry("settings"),
  tool("list_step", { resourceUri: `${LIST}?row=1`, visibility: ["app"] }),
  tool("setup_step", { resourceUri: `${SETUP}?step=2`, visibility: ["app"] }),
  tool("other_step", { resourceUri: OTHER, visibility: ["app"] }),
  tool("prefix_step", { resourceUri: `${LIST}/more`, visibility: ["app"] }),
  tool("shared", { resourceUri: LIST, visibility: ["model", "app"] }),
  tool("model_only", { resourceUri: LIST, visibility: ["model"] }),
  tool("nobody", { resourceUri: LIST, visibility: [] }),
  tool("no_ui", { visibility: ["app"] }),
  tool("denied_step", { resourceUri: LIST, visibility: ["app"] }),
  { name: "plain", inputSchema: { type: "object" } },
];

const opened: Array<() => unknown> = [];
after(async () => {
  for (const f of opened.reverse()) await f();
});

interface Env {
  fx: Fixture;
  apps: McpApps;
  logs: string[];
  data: { now: ConnectionsData };
}
async function setup(fixture: FixtureOptions = {}, deps: Partial<McpAppsDeps> = {}, deny: string[] = ["denied_step"]): Promise<Env> {
  const fx = await startFixture({ tools: TOOLS, screens: [LIST, SETUP, OTHER, `${SETUP}?step=2`, `${LIST}/more`], results: { settings: () => link(`${SETUP}?from=list`), ...Object.fromEntries(TOOLS.slice(1).map((t) => [t.name, () => link(OTHER)])) }, ...fixture });
  const data = { now: { version: 1, common: { web: { transport: "http", url: fx.url, tools: { deny }, timeoutMs: 5000 } }, sessions: {} } as unknown as ConnectionsData };
  const logs: string[] = [];
  const apps = createMcpApps({ connections: () => data.now, secret: () => undefined, log: (m) => logs.push(m), ...deps });
  opened.push(() => fx.close(), () => apps.closeAll());
  return { fx, apps, logs, data };
}
async function openWeb(env: Env, name = "settings", caller = A): Promise<string> {
  const o = await env.apps.open({ name: "web" }, name, true, caller);
  assert.equal(o.status, "OK");
  return o.appSessionId!;
}
let seq = 0;
const call = async (env: Env, id: string, name: string, origin: McpAppCallOrigin, args?: unknown, caller: McpAppCaller | undefined = A) =>
  (await env.apps.callTool({ appSessionId: id, callId: `c${++seq}`, name, arguments: args, origin }, caller)).status;
const sent = (fx: Fixture) => ({ calls: fx.calls.length, reads: fx.reads.length });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("header: 無い時だけ undefined。不正な値は null", () => {
  assert.equal(webSubjectOf(undefined), undefined);
  assert.equal(webSubjectOf(SUB_A), SUB_A);
  for (const bad of ["", " ", "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), `${SUB_A}\n`, `${SUB_A}, ${SUB_A}`, [SUB_A], [SUB_A, SUB_A]]) assert.equal(webSubjectOf(bad), null, JSON.stringify(bad));
});

test("uiBase: query だけを除き、他の形は断る", () => {
  assert.equal(uiBase(`${LIST}?a=1`), LIST);
  for (const bad of [null, 1, "", "ui://web", "ui://web/", "https://web/list.html", "file:///etc/passwd", `${LIST}#x`, `${LIST}?a#x`, "ui://web/../list.html", "ui://web/a//b", "ui://web/%2e", "ui://u@web/list.html", "ui://web:1/list.html", "ui://web/a b", `ui://web/${"a".repeat(2048)}`]) assert.equal(uiBase(bad), null, String(bad));
});

test("open: settingsOnly と利用者の識別は必ず組。片方だけ・不正な識別は先へつながず FORBIDDEN", async () => {
  const env = await setup();
  const cases: Array<[boolean | undefined, McpAppCaller | undefined]> = [
    [undefined, A],
    [false, A],
    [true, undefined],
    [true, { key: "key-1", subject: null }],
    [true, { key: "key-1", subject: "A".repeat(64) }],
    [true, { key: null, subject: SUB_A }],
  ];
  for (const [only, caller] of cases) {
    const r = await env.apps.open({ name: "web" }, "settings", only, caller);
    assert.deepEqual([r.status, r.appSessionId, r.tool, r.resource], ["FORBIDDEN", null, null, null], JSON.stringify([only, caller]));
  }
  assert.deepEqual(env.fx.methods, []);
  assert.equal(env.apps.size(), 0);
});

test("open: 唯一の許可された直接起動の道具だけを開く。他は resources/read の前に FORBIDDEN", async () => {
  const env = await setup();
  for (const name of ["list_step", "shared", "denied_step", "plain", "no_such"]) assert.equal((await env.apps.open({ name: "web" }, name, true, A)).status, "FORBIDDEN", name);
  const none = await setup({ tools: TOOLS.slice(1) });
  assert.equal((await none.apps.open({ name: "web" }, "list_step", true, A)).status, "FORBIDDEN");
  const two = await setup({ tools: [entry("settings"), entry("second", SETUP)] });
  for (const name of ["settings", "second"]) assert.equal((await two.apps.open({ name: "web" }, name, true, A)).status, "FORBIDDEN", name);
  const denied = await setup({}, {}, ["settings"]);
  assert.equal((await denied.apps.open({ name: "web" }, "settings", true, A)).status, "FORBIDDEN");
  for (const e of [env, none, two, denied]) {
    assert.deepEqual(sent(e.fx), { calls: 0, reads: 0 });
    assert.equal(e.apps.size(), 0);
  }
  // 許可外の宣言は数えない
  const one = await setup({ tools: [entry("settings"), entry("second", SETUP)] }, {}, ["second"]);
  const o = await one.apps.open({ name: "web" }, "settings", true, A);
  assert.equal(o.status, "OK");
  assert.equal(o.resource?.uri, LIST);
  assert.deepEqual(one.fx.reads, [LIST]);
  assert.equal(one.fx.calls.length, 0);
});

test("callTool: 直接起動の道具は引数なしだけ。他は View からの、紐付いた画面の画面専用の道具だけ", async () => {
  const env = await setup();
  const id = await openWeb(env);
  const refused: Array<[string, McpAppCallOrigin, unknown]> = [
    ["settings", "USER", { a: 1 }],
    ["settings", "VIEW", { a: 1 }],
    ["settings", "USER", []],
    ["settings", "USER", "x"],
    ["settings", "USER", 0],
    ["list_step", "USER", {}],
    ["setup_step", "VIEW", {}],
    ["other_step", "VIEW", {}],
    ["prefix_step", "VIEW", {}],
    ["shared", "VIEW", {}],
    ["shared", "USER", {}],
    ["model_only", "VIEW", {}],
    ["model_only", "USER", {}],
    ["nobody", "VIEW", {}],
    ["no_ui", "VIEW", {}],
    ["denied_step", "VIEW", {}],
    ["plain", "VIEW", {}],
    ["plain", "USER", {}],
    ["no_such", "VIEW", {}],
  ];
  for (const [name, origin, args] of refused) assert.equal(await call(env, id, name, origin, args), "FORBIDDEN", `${origin} ${name} ${JSON.stringify(args)}`);
  assert.equal(env.fx.calls.length, 0);

  assert.equal(await call(env, id, "list_step", "VIEW", { any: 1 }), "OK");
  for (const origin of ["USER", "VIEW"] as const) for (const args of [undefined, null, {}]) assert.equal(await call(env, id, "settings", origin, args), "OK");
  assert.equal(env.fx.calls.length, 7);
});

test("callTool: 直接起動の道具も、View からは visibility に app が要る。app だけの時も引数は渡せない", async () => {
  const model = await setup({ tools: [entry("settings", LIST, { visibility: ["model"] })] });
  const m = await openWeb(model);
  assert.equal(await call(model, m, "settings", "VIEW", {}), "FORBIDDEN");
  assert.equal(model.fx.calls.length, 0);
  assert.equal(await call(model, m, "settings", "USER"), "OK");
  const app = await setup({ tools: [entry("settings", LIST, { visibility: ["app"] })] });
  const a = await openWeb(app);
  assert.equal(await call(app, a, "settings", "VIEW", { a: 1 }), "FORBIDDEN");
  assert.equal(app.fx.calls.length, 0);
  assert.equal(await call(app, a, "settings", "VIEW", {}), "OK");
});

test("画面の紐付け: USER で呼んだ直接起動の成功の結果の resource_link だけが画面を足す", async () => {
  const env = await setup();
  const id = await openWeb(env);
  // View の呼び出しと、読んだだけの画面からは紐付かない
  assert.equal(await call(env, id, "settings", "VIEW", {}), "OK");
  assert.equal(await call(env, id, "list_step", "VIEW", {}), "OK");
  assert.equal((await env.apps.readResource(id, LIST, A)).status, "OK");
  const n = sent(env.fx);
  assert.equal(await call(env, id, "setup_step", "VIEW", {}), "FORBIDDEN");
  assert.equal(await call(env, id, "other_step", "VIEW", {}), "FORBIDDEN");
  assert.equal((await env.apps.readResource(id, SETUP, A)).status, "FORBIDDEN");
  assert.deepEqual(sent(env.fx), n);

  assert.equal(await call(env, id, "settings", "USER"), "OK");
  assert.equal(await call(env, id, "setup_step", "VIEW", { v: 1 }), "OK");
  assert.equal((await env.apps.readResource(id, `${SETUP}?step=2`, A)).status, "OK");
  assert.equal(await call(env, id, "other_step", "VIEW", {}), "FORBIDDEN", "他の道具の結果の link は使わない");
  // 紐付けは session ごと
  const second = await openWeb(env);
  assert.equal(await call(env, second, "setup_step", "VIEW", {}), "FORBIDDEN");
});

test("画面の紐付け: 失敗・isError・大きすぎる結果・中止した呼び出し・不正な URI からは紐付かない", async () => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const cases: Array<[string, () => unknown, string, Partial<McpAppsDeps>]> = [
    ["isError", () => ({ ...link(SETUP), isError: true }), "OK", {}],
    ["上限", () => link(SETUP), "TOO_LARGE", { maxResultBytes: 16 }],
    ["不正な URI", () => link(`${SETUP}#x`, "https://web/setup.html", "ui://web/../setup.html"), "OK", {}],
    ["link でない", () => ({ content: [{ type: "text", text: SETUP }], structuredContent: { type: "resource_link", uri: SETUP } }), "OK", {}],
  ];
  for (const [label, result, status, deps] of cases) {
    const env = await setup({ results: { settings: result } }, deps);
    const id = await openWeb(env);
    assert.equal(await call(env, id, "settings", "USER"), status, label);
    assert.equal(await call(env, id, "setup_step", "VIEW", {}), "FORBIDDEN", label);
    assert.equal(env.fx.calls.length, 1, label);
  }

  const env = await setup({ results: { settings: async () => (await held, link(SETUP)) } });
  const id = await openWeb(env);
  const p = env.apps.callTool({ appSessionId: id, callId: "slow", name: "settings", origin: "USER" }, A);
  for (let i = 0; i < 100 && env.fx.calls.length === 0; i++) await sleep(20);
  for (const [who, caller] of INTRUDERS) assert.equal(env.apps.cancel(id, "slow", caller), false, who);
  assert.equal(env.apps.cancel(id, "slow", A), true);
  assert.equal((await p).status, "CANCELLED");
  release();
  await sleep(50);
  assert.equal(await call(env, id, "setup_step", "VIEW", {}), "FORBIDDEN");
  assert.equal(env.fx.calls.length, 1);
});

test("readResource: 紐付いた画面だけを読む。他は先へ送らない", async () => {
  const env = await setup();
  const id = await openWeb(env);
  assert.equal(await call(env, id, "settings", "USER"), "OK");
  const n = sent(env.fx);
  for (const uri of [OTHER, `${LIST}/more`, `${LIST}x`, `${LIST}#x`, `${LIST}?a#x`, "ui://web/", "ui://web/x/../list.html", "file:///etc/passwd", "https://web/list.html", ""]) {
    assert.deepEqual(await env.apps.readResource(id, uri, A), { status: "FORBIDDEN", result: null }, uri);
  }
  assert.deepEqual(sent(env.fx), n);
  assert.equal((await env.apps.readResource(id, LIST, A)).status, "OK");
  assert.equal((await env.apps.readResource(id, SETUP, A)).status, "OK");
});

test("持ち主: 違う利用者・違う鍵・Desktop には CLOSED / false。session は残り、設定の変更でも閉じさせない", async () => {
  const env = await setup();
  const id = await openWeb(env);
  const n = sent(env.fx);
  const probe = async (label: string, target: string, caller: McpAppCaller | undefined) => {
    // call() の既定の引数は undefined を A に替えるので、ここは直接呼ぶ
    assert.equal((await env.apps.callTool({ appSessionId: target, callId: "x", name: "settings", origin: "USER" }, caller)).status, "CLOSED", label);
    assert.equal((await env.apps.readResource(target, LIST, caller)).status, "CLOSED", label);
    assert.equal(env.apps.cancel(target, "x", caller), false, label);
    assert.equal(env.apps.close(target, caller), false, label);
  };
  for (const [who, caller] of INTRUDERS) await probe(who, id, caller);
  // 逆向き: Desktop の session を Web からは扱えない
  const desk = (await env.apps.open({ name: "web" }, "settings")).appSessionId!;
  for (const [who, caller] of [["Web", A], ...INTRUDERS.filter(([, c]) => c)] as typeof INTRUDERS) await probe(who, desk, caller);
  assert.deepEqual(sent(env.fx), { ...n, reads: n.reads + 1 }, "増えたのは Desktop の open の 1 回だけ");
  assert.equal(env.apps.size(), 2);

  env.data.now = { version: 1, common: { web: { transport: "http", url: env.fx.url, timeoutMs: 4000 } }, sessions: {} } as unknown as ConnectionsData;
  for (const [who, caller] of INTRUDERS) await probe(who, id, caller);
  assert.equal(env.apps.size(), 2);
  assert.equal(await call(env, id, "settings", "USER"), "STALE");
  assert.equal(env.apps.size(), 1);
});

test("持ち主: 違う利用者の要求は無操作の期限を延ばさない", async () => {
  const env = await setup({}, { idleMs: 1500 });
  const id = await openWeb(env);
  await sleep(950);
  for (const [who, caller] of INTRUDERS) {
    assert.equal((await env.apps.readResource(id, LIST, caller)).status, "CLOSED", who);
    assert.equal((await env.apps.callTool({ appSessionId: id, callId: "x", name: "settings", origin: "USER" }, caller)).status, "CLOSED", who);
    assert.equal(env.apps.cancel(id, "x", caller), false);
    assert.equal(env.apps.close(id, caller), false);
  }
  assert.equal(env.apps.size(), 1);
  await sleep(950);
  assert.equal(env.apps.size(), 0);
});

test("Desktop: 制限なしのまま（引数・USER の道具・任意の画面）。log に利用者の識別を出さない", async () => {
  const env = await setup();
  const id = (await env.apps.open({ name: "web" }, "shared")).appSessionId!;
  const desk = async (name: string, origin: McpAppCallOrigin, args?: unknown) => (await env.apps.callTool({ appSessionId: id, callId: `d${++seq}`, name, arguments: args, origin })).status;
  assert.equal(await desk("settings", "USER", { a: 1 }), "OK");
  assert.equal(await desk("plain", "USER", { a: 1 }), "OK");
  assert.equal(await desk("other_step", "VIEW", {}), "OK");
  assert.equal(await desk("no_such", "USER"), "NOT_FOUND");
  assert.equal((await env.apps.readResource(id, OTHER)).status, "OK");
  assert.equal(env.apps.close(id), true);

  const web = await openWeb(env);
  await call(env, web, "plain", "VIEW", {});
  await env.apps.readResource(web, OTHER, A);
  assert.equal(env.apps.close(web, A), true);
  assert.ok(env.logs.some((l) => l.includes("道具 plain → FORBIDDEN")));
  for (const l of env.logs) assert.ok(!l.includes(SUB_A) && !l.includes("key-1") && !l.includes("ui://"), l);
});

const OPEN = `mutation($only: Boolean){ mcpAppOpen(target:{name:"web"}, toolName:"settings", settingsOnly:$only){ status appSessionId } }`;
const CALL = `mutation($id: ID!){ mcpAppCallTool(appSessionId:$id, callId:"g", name:"settings", origin:USER){ status } }`;
const READ = `mutation($id: ID!, $uri: String!){ mcpAppReadResource(appSessionId:$id, uri:$uri){ status } }`;
const CANCEL = `mutation($id: ID!){ mcpAppCancel(appSessionId:$id, callId:"g") }`;
const CLOSE = `mutation($id: ID!){ mcpAppClose(appSessionId:$id) }`;

test("GraphQL: 鍵の識別の無い Web の要求は断る。context に利用者が無ければ Desktop", async () => {
  const env = await setup();
  const run = async (source: string, variableValues: Record<string, unknown>, ctx: Record<string, unknown>) => {
    const r = await graphql({ schema: buildSchema(), source, variableValues, contextValue: { services: { mcpApps: env.apps }, launcher: false, ...ctx } as unknown as GraphqlContext });
    assert.equal(r.errors, undefined);
    return r.data as Record<string, any>;
  };
  assert.equal((await run(OPEN, { only: true }, { webSubject: SUB_A })).mcpAppOpen.status, "FORBIDDEN");
  assert.equal((await run(OPEN, { only: true }, {})).mcpAppOpen.status, "FORBIDDEN");
  assert.deepEqual(env.fx.methods, []);
  assert.equal((await run(OPEN, {}, {})).mcpAppOpen.status, "OK");
});

const KEYS: Record<string, string> = { "Bearer web-one": "key-1", "Bearer web-two": "key-2" };
let http: HttpHandle;
let web: Env;
before(async () => {
  web = await setup();
  http = await startHttpServer({
    createServer: () => {
      throw new Error("unused");
    },
    graphql: createGraphqlHandler({ mcpApps: web.apps } as unknown as GraphqlServices, () => {}),
    clientKeys: { identify: (h: string | undefined) => (h && KEYS[h] ? { kind: "desktop", id: KEYS[h] } : undefined) } as never,
    port: 0,
    bind: "127.0.0.1",
    token: "test-token-0123456789",
    log: () => {},
  });
  opened.push(() => http.close());
});

/** fetch は同名の header をまとめるので、node:http で値の数だけ別の行として送る。 */
function post(query: string, variables: Record<string, unknown>, subjects: string[], auth = "Bearer web-one"): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | string[]> = { "content-type": "application/json", authorization: auth };
    if (subjects.length) headers[WEB_SUBJECT_HEADER] = subjects;
    const req = request({ host: "127.0.0.1", port: http.port, path: "/graphql", method: "POST", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (c: string) => (body += c));
      res.on("end", () => {
        try {
          assert.equal(res.statusCode, 200, body);
          const r = JSON.parse(body) as { data: Record<string, any>; errors?: unknown };
          assert.equal(r.errors, undefined, body);
          resolve(r.data);
        } catch (e) {
          reject(e as Error);
        }
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify({ query, variables }));
  });
}

test("HTTP: header と鍵が持ち主になり、不正・重複の header は Desktop に落ちずに断る", async () => {
  for (const bad of [[""], ["A".repeat(64)], [SUB_A.slice(1)], [SUB_A, SUB_A]]) {
    for (const only of [true, undefined]) assert.equal((await post(OPEN, { only }, bad)).mcpAppOpen.status, "FORBIDDEN", JSON.stringify(bad));
  }
  assert.equal((await post(OPEN, {}, [SUB_A])).mcpAppOpen.status, "FORBIDDEN");
  assert.equal((await post(OPEN, { only: true }, [])).mcpAppOpen.status, "FORBIDDEN");
  assert.deepEqual(web.fx.methods, []);

  const o = (await post(OPEN, { only: true }, [SUB_A])).mcpAppOpen;
  assert.equal(o.status, "OK");
  const id = o.appSessionId as string;
  const n = sent(web.fx);
  const others: Array<[string[], string?]> = [[[SUB_B]], [[SUB_A], "Bearer web-two"], [[]], [[SUB_A, SUB_A]], [[""]]];
  for (const [subjects, auth] of others) {
    const label = JSON.stringify([subjects, auth]);
    assert.equal((await post(CALL, { id }, subjects, auth)).mcpAppCallTool.status, "CLOSED", label);
    assert.equal((await post(READ, { id, uri: LIST }, subjects, auth)).mcpAppReadResource.status, "CLOSED", label);
    assert.equal((await post(CANCEL, { id }, subjects, auth)).mcpAppCancel, false, label);
    assert.equal((await post(CLOSE, { id }, subjects, auth)).mcpAppClose, false, label);
  }
  assert.equal((await post(READ, { id, uri: OTHER }, [SUB_A])).mcpAppReadResource.status, "FORBIDDEN");
  assert.deepEqual(sent(web.fx), n);
  assert.equal((await post(CALL, { id }, [SUB_A])).mcpAppCallTool.status, "OK");
  assert.equal((await post(READ, { id, uri: SETUP }, [SUB_A])).mcpAppReadResource.status, "OK");
  assert.equal((await post(CLOSE, { id }, [SUB_A])).mcpAppClose, true);

  // header の無い要求は今までどおり。同じ Desktop の別の鍵からも扱える
  const d = (await post(OPEN, {}, [])).mcpAppOpen;
  assert.equal(d.status, "OK");
  assert.equal((await post(CLOSE, { id: d.appSessionId }, [SUB_A])).mcpAppClose, false);
  assert.equal((await post(READ, { id: d.appSessionId, uri: OTHER }, [], "Bearer web-two")).mcpAppReadResource.status, "OK");
  assert.equal((await post(CLOSE, { id: d.appSessionId }, [])).mcpAppClose, true);
});

const B: McpAppCaller = { key: "key-1", subject: SUB_B };
const openDesktop = async (env: Env) => (await env.apps.open({ name: "web" }, "settings")).appSessionId!;
const alive = async (env: Env, id: string, caller?: McpAppCaller) => (await env.apps.readResource(id, LIST, caller)).status === "OK";

test("上限: Web の open は自分の古い物だけを閉じ、他の利用者と Desktop の物を残す", async () => {
  const env = await setup({}, { maxSessions: 4 });
  const desktop = await openDesktop(env);
  const b = await openWeb(env, "settings", B);
  const a1 = await openWeb(env);
  const a2 = await openWeb(env);
  const a3 = await openWeb(env);
  assert.equal(env.apps.size(), 4);
  assert.deepEqual([await alive(env, desktop), await alive(env, b, B), await alive(env, a1, A), await alive(env, a2, A), await alive(env, a3, A)], [true, true, false, true, true]);
});

test("上限: 自分の物が無い Web の open は容量の error で断り、何も閉じず、先へもつながない", async () => {
  const env = await setup({}, { maxSessions: 2 });
  const desktop = await openDesktop(env);
  const b = await openWeb(env, "settings", B);
  const before = env.fx.methods.length;
  for (const caller of [A, { key: "key-2", subject: SUB_B }]) await assert.rejects(env.apps.open({ name: "web" }, "settings", true, caller), McpAppCapacityError);
  assert.equal(env.fx.methods.length, before);
  assert.deepEqual([env.apps.size(), await alive(env, desktop), await alive(env, b, B)], [2, true, true]);
  // 空けば開ける
  env.apps.close(b, B);
  assert.ok(await openWeb(env));
  assert.ok(await alive(env, desktop));
});

test("上限: 失敗する Web の open は、自分の物も閉じない", async () => {
  const env = await setup({}, { maxSessions: 1 });
  const a = await openWeb(env);
  assert.equal((await env.apps.open({ name: "web" }, "shared", true, A)).status, "FORBIDDEN");
  assert.ok(await alive(env, a, A));
});

test("上限: 同時の open でも、空きの 1 つを取れなかった側は他の物を閉じずに断られる", async () => {
  const env = await setup({}, { maxSessions: 2 });
  const desktop = await openDesktop(env);
  const r = await Promise.allSettled([env.apps.open({ name: "web" }, "settings", true, A), env.apps.open({ name: "web" }, "settings", true, B)]);
  assert.deepEqual(r.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.ok((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason instanceof McpAppCapacityError);
  assert.deepEqual([env.apps.size(), await alive(env, desktop)], [2, true]);
});

test("上限: Desktop の open は今までどおり、持ち主を問わず最も古い物を閉じる", async () => {
  const env = await setup({}, { maxSessions: 2 });
  const a = await openWeb(env);
  const d1 = await openDesktop(env);
  const d2 = await openDesktop(env);
  assert.deepEqual([await alive(env, a, A), await alive(env, d1), await alive(env, d2)], [false, true, true]);
  await openDesktop(env);
  assert.deepEqual([await alive(env, d1), await alive(env, d2)], [false, true]);
});

test("上限: GraphQL では容量の error の文を返し、利用者の識別を含めない", async () => {
  const env = await setup({}, { maxSessions: 1 });
  await openDesktop(env);
  const contextValue = { services: { mcpApps: env.apps } as unknown as GraphqlServices, launcher: false, client: { kind: "desktop", id: "key-1" }, webSubject: SUB_A } as GraphqlContext;
  const r = await graphql({ schema: buildSchema(), source: 'mutation { mcpAppOpen(target: { name: "web" }, toolName: "settings", settingsOnly: true) { status } }', contextValue });
  assert.equal(r.errors?.[0]?.extensions.code, "OPERATION_FAILED");
  assert.match(r.errors![0]!.message, /上限/);
  assert.ok(!JSON.stringify(r).includes(SUB_A));
});

// #286 T5: 設定用の App が受け取った form の URL だけを、その接続の中継の path にする
const FORM_ID = "MARKFORM0286";
const WEB = "https://web.example.test";
async function authEnv(deps: Partial<McpAppsDeps> = {}) {
  let url = "";
  const waiting = (u: unknown, more: Record<string, unknown> = {}) => ({ content: [{ type: "text", text: "waiting" }], structuredContent: { status: "waiting", action: { type: "open", url: u } }, ...more });
  const box = { answer: () => waiting(url) as unknown };
  const env = await setup({ results: { settings: () => link(`${SETUP}?from=list`), setup_step: () => box.answer() } as never }, deps);
  const origin = new URL(env.fx.url).origin;
  url = `${origin}/credential/form/${FORM_ID}`;
  const id = await openWeb(env);
  await call(env, id, "settings", "USER");
  const give = async (u: unknown, more?: Record<string, unknown>, session = id) => {
    box.answer = () => waiting(u, more);
    assert.equal(await call(env, session, "setup_step", "VIEW"), "OK");
  };
  return { env, id, url, origin, give, waiting, answer: (f: () => unknown) => void (box.answer = f), page: (u: string, caller: McpAppCaller | undefined = A, session = id, web: string | undefined = WEB) => env.apps.authPage(session, u, caller, web) };
}
const RELAY = `/api/mcp-auth/common/web/credential/form/${FORM_ID}`;

test("authPage: 道具の結果に在った、この接続の form だけを中継の path にする。log に id を残さない", async () => {
  const t = await authEnv();
  assert.equal(t.page(t.url), null, "結果に在る前は断る");
  await t.give(t.url);
  assert.equal(t.page(t.url), RELAY);
  // 渡すのは 1 回だけ。状態の問い合わせが同じ URL を返しても戻らない
  assert.equal(t.page(t.url), null);
  await t.give(t.url);
  assert.equal(t.page(t.url), null);
  // MCP server が入口を知っている時（--callback-base-url）。この Web の origin との完全一致だけ
  for (const other of ["https://evil.example.test", "http://web.example.test", "https://web.example.test:8443", "https://web.example.test.evil.test"]) {
    await t.give(other + RELAY);
    assert.equal(t.page(other + RELAY), null, other);
  }
  // 同じ form を公開の URL で示しても、もう渡さない
  await t.give(WEB + RELAY);
  assert.equal(t.page(WEB + RELAY), null);
  const next = await authEnv();
  await next.give(WEB + RELAY);
  assert.equal(next.env.apps.authPage(next.id, WEB + RELAY, A), null, "origin の分からない要求");
  assert.equal(next.page(WEB + RELAY), RELAY);
  // 逆の順でも同じ
  await next.give(next.url);
  assert.equal(next.page(next.url), null);
  assert.ok(t.env.logs.some((l) => l.includes("auth-page")));
  assert.ok(!t.env.logs.join("\n").includes(FORM_ID));
});

test("authPage: 他の利用者・Desktop・閉じた session・設定の変わった接続には渡さない", async () => {
  const t = await authEnv();
  await t.give(t.url);
  for (const [who, caller] of INTRUDERS) assert.equal(t.env.apps.authPage(t.id, t.url, caller), null, who);
  // 同じ接続でも別の session では使えない
  assert.equal(t.page(t.url, A, await openWeb(t.env)), null);
  // Desktop が自分で開いた session も対象外
  const desk = await t.env.apps.open({ name: "web" }, "settings");
  await t.env.apps.callTool({ appSessionId: desk.appSessionId!, callId: "d1", name: "setup_step", origin: "VIEW" });
  assert.equal(t.env.apps.authPage(desk.appSessionId!, t.url), null);
  await t.give(`${t.origin}/credential/form/SECOND`);
  assert.equal(t.page(t.url), RELAY, "断られた要求は使った事にならない");
  t.env.data.now = { version: 1, common: { web: { transport: "http", url: "http://127.0.0.1:1/mcp" } }, sessions: {} } as unknown as ConnectionsData;
  assert.equal(t.page(`${t.origin}/credential/form/SECOND`), null);
});

test("authPage: 結果に在っても、この接続の form でない URL は渡さない", async () => {
  const t = await authEnv();
  const f = `credential/form/${FORM_ID}`;
  for (const bad of [
    `https://evil.example.test/${f}`, `${t.origin}/other/${f}`, `${t.origin}/mcp`, `${t.origin}/credential/callback`, `${t.url}?a=1`, `${t.url}#a`, `${t.url}/`, `${t.origin}/credential/form/a-b`,
    `${t.origin}//${f}`, `${t.origin}/x/../${f}`, `${t.origin}/%2e/${f}`, t.url.replace("http://", "http://u:p@"), `https://web.example.test/api/mcp-auth/common/other/${f}`, `https://web.example.test/api/mcp-auth/session/p1/web/${f}`, `javascript:${t.url}`, "https://github.com/login",
  ]) {
    await t.give(bad);
    assert.equal(t.page(bad), null, bad);
  }
  // 失敗の結果と、text だけに在る URL は数えない
  await t.give(t.url, { isError: true });
  assert.equal(t.page(t.url), null);
});

test("authPage: session の接続は session の中継になる。GraphQL は識別の無い要求に null を返す", async () => {
  const t = await authEnv();
  const entry2 = (t.env.data.now.common as Record<string, unknown>).web;
  t.env.data.now = { version: 1, common: {}, sessions: { p1: { web: entry2 } } } as unknown as ConnectionsData;
  const o = await t.env.apps.open({ name: "web", session: "p1" }, "settings", true, A);
  const id = o.appSessionId!;
  await call(t.env, id, "settings", "USER");
  await call(t.env, id, "setup_step", "VIEW");
  const want = `/api/mcp-auth/session/p1/web/credential/form/${FORM_ID}`;
  const ask = async (ctx: Record<string, unknown>) => {
    const r = await graphql({ schema: buildSchema(), source: "mutation($i: ID!, $u: String!){ mcpAppAuthPage(appSessionId: $i, url: $u) }", variableValues: { i: id, u: t.url }, contextValue: { services: { mcpApps: t.env.apps }, launcher: false, client: { kind: "desktop", id: "key-1" }, ...ctx } as unknown as GraphqlContext });
    assert.equal(r.errors, undefined);
    return r.data?.mcpAppAuthPage;
  };
  for (const ctx of [{}, { webSubject: null }, { webSubject: SUB_B }, { webSubject: SUB_A, client: undefined }]) assert.equal(await ask(ctx), null);
  assert.equal(await ask({ webSubject: SUB_A }), want);
});

test("authPage: 渡した URL は session が終わるまで戻らない。数の上限に達したら以後は渡さない", async () => {
  const t = await authEnv();
  const at = (n: number) => `${t.origin}/credential/form/F${n}`;
  for (let n = 0; n < MAX_GIVEN_FORMS; n++) {
    await t.give(at(n));
    assert.ok(t.page(at(n)), String(n));
  }
  for (const n of [0, 1, MAX_GIVEN_FORMS - 1, MAX_GIVEN_FORMS]) {
    await t.give(at(n));
    assert.equal(t.page(at(n)), null, String(n));
  }
});

test("authPage: 自動の許可は、今の操作の form にだけ出し、次の操作・中止・終了で取り消す。状態の保持だけでは消えない", async () => {
  const live = new Set<string>();
  const grants = { give: (f: { page: string }) => (live.add(f.page), () => void live.delete(f.page)), take: () => [] };
  const t = await authEnv({ authGrants: grants, maxSessions: 2 });
  const P = (n: string) => `credential/form/${n}`;
  let n = 0;
  /** 登録を始めて form を受け取るまで。 */
  const begin = async (id = t.id) => {
    const f = `AUTO${++n}`;
    await t.give(`${t.origin}/credential/form/${f}`, {}, id);
    return { f, page: () => t.page(`${t.origin}/credential/form/${f}`, A, id) };
  };
  const given = async (id = t.id) => {
    const b = await begin(id);
    assert.ok(b.page());
    assert.deepEqual([...live], [P(b.f)]);
  };
  await given();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(live.size, 1, "何もしなければ残る");
  for (const [who, caller] of INTRUDERS) {
    t.env.apps.cancel(t.id, "none", caller);
    t.env.apps.close(t.id, caller);
    t.env.apps.authPage(t.id, t.url, caller);
    await t.env.apps.callTool({ appSessionId: t.id, callId: `x${who}`, name: "setup_step", origin: "VIEW" }, caller);
    assert.equal(live.size, 1, `${who} には取り消せない`);
  }
  await call(t.env, t.id, "setup_step", "VIEW");
  assert.equal(live.size, 0, "次の道具の呼び出し");
  await given();
  await call(t.env, t.id, "model_only", "VIEW");
  assert.equal(live.size, 0, "断られる呼び出しでも");
  await given();
  t.env.apps.cancel(t.id, "none", A);
  assert.equal(live.size, 0, "中止");
  await given();
  await given();
  const before = await begin();
  await call(t.env, t.id, "list_step", "VIEW");
  assert.ok(before.page(), "path は今までどおり渡す");
  assert.equal(live.size, 0, "前の操作の form は手動");
  const stopped = await begin();
  t.env.apps.cancel(t.id, "none", A);
  assert.ok(stopped.page());
  assert.equal(live.size, 0, "中止の後に渡した form も手動");

  // 遅れて届く前の操作の結果
  let release = () => {};
  const late = `${t.origin}/credential/form/LATE`;
  t.answer(async () => (await new Promise<void>((r) => (release = r)), t.waiting(late)));
  const pending = call(t.env, t.id, "setup_step", "VIEW");
  await new Promise((r) => setTimeout(r, 30));
  await call(t.env, t.id, "list_step", "VIEW");
  release();
  assert.equal(await pending, "OK");
  assert.ok(t.page(late));
  assert.equal(live.size, 0, "遅れて届いた form は手動");

  await given();
  t.env.apps.close(t.id, A);
  assert.equal(live.size, 0, "終了");
  const second = await openWeb(t.env);
  await call(t.env, second, "settings", "USER");
  await given(second);
  await openWeb(t.env);
  await openWeb(t.env);
  assert.equal(live.size, 0, "上限で閉じられた");
});

test("Web の origin の header: origin そのものの形だけを読み、/graphql の mutation まで届く。GET では呼べない", async () => {
  assert.equal(webOriginOf(WEB), WEB);
  for (const bad of [undefined, "", "null", `${WEB}/`, `${WEB}/a`, "https://u@web.example.test", "HTTPS://web.example.test", "ftp://web.example.test", `${WEB}, ${WEB}`, [WEB]]) assert.equal(webOriginOf(bad as never), undefined, String(bad));
  const t = await authEnv();
  const key = "test-token-0123456789";
  const h = await startHttpServer({ createServer: () => { throw new Error("unused"); }, graphql: createGraphqlHandler({ mcpApps: t.env.apps } as unknown as GraphqlServices, () => {}), port: 0, bind: "127.0.0.1", token: key, log: () => {} });
  opened.push(() => h.close());
  const o = await t.env.apps.open({ name: "web" }, "settings", true, { key: "token", subject: SUB_A });
  const mine = { key: "token", subject: SUB_A };
  await call(t.env, o.appSessionId!, "settings", "USER", undefined, mine);
  await t.give(WEB + RELAY);
  await call(t.env, o.appSessionId!, "setup_step", "VIEW", undefined, mine);
  const query = "mutation($i: ID!, $u: String!){ mcpAppAuthPage(appSessionId: $i, url: $u) }";
  const variables = { i: o.appSessionId, u: WEB + RELAY };
  const headers = { authorization: `Bearer ${key}`, [WEB_SUBJECT_HEADER]: SUB_A };
  const base = `http://127.0.0.1:${h.port}/graphql`;
  const post = async (more: Record<string, string>) => ((await (await fetch(base, { method: "POST", headers: { ...headers, ...more, "content-type": "application/json" }, body: JSON.stringify({ query, variables }) })).json()) as { data: { mcpAppAuthPage: string | null } }).data.mcpAppAuthPage;
  const got = await fetch(`${base}?${new URLSearchParams({ query, variables: JSON.stringify(variables) })}`, { headers: { ...headers, [WEB_ORIGIN_HEADER]: WEB } });
  assert.equal(got.status, 405);
  await got.text();
  assert.equal(await post({}), null);
  assert.equal(await post({ [WEB_ORIGIN_HEADER]: "https://evil.example.test" }), null);
  assert.equal(await post({ [WEB_ORIGIN_HEADER]: WEB }), RELAY);
  assert.equal(await post({ [WEB_ORIGIN_HEADER]: WEB }), null);
});
