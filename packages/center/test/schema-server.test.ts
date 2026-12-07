import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isSchemaDiscovery } from "@agent-hand/bantou-protocol";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { startHttpServer } from "../src/http.js";
import { buildSessionMcp } from "../src/mcp-session.js";
import { connectionsFromSettings } from "../src/mcp-connections.js";
import { expandEnvRefs } from "../src/mcp-server-def.js";
import type { GuardrailSchema } from "../src/project-settings.js";
import {
  applyOpenspec,
  OPENSPEC_SERVER_KEY,
  SCHEMA_MCP_PATH,
  launchSchemaOf,
  schemaDiscoveryOf,
  withSchemaSource,
  schemaSourceFromFile,
} from "../src/schema-server.js";

const TOKEN = "test-token-0123456789";
const ACCEPT = "application/json, text/event-stream";

const def = (schema: string, templates: Record<string, string> = {}): GuardrailSchema => ({ schema, templates });

async function boot(initial: Record<string, GuardrailSchema>) {
  const schemas = { ...initial };
  const h = await startHttpServer({
    createServer: () => new McpServer({ name: "x", version: "0" }),
    schemas: () => schemas,
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log: () => {},
  });
  const url = `http://127.0.0.1:${h.port}${SCHEMA_MCP_PATH}`;
  // protocol 2.2.0: /mcp/schemas は Authorization を求めない（付けない要求で使う）
  const auth: Record<string, string> = {};
  return { h, schemas, url, auth, port: h.port };
}

/** JSON-RPC を 1 回 POST する（stateless。session を張らない）。 */
async function rpc(url: string, headers: Record<string, string>, method: string, params?: unknown) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT, ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  const text = await r.text();
  return { status: r.status, type: r.headers.get("content-type") ?? "", sid: r.headers.get("mcp-session-id"), json: text ? (JSON.parse(text) as Record<string, any>) : undefined };
}

test("schema server（protocol 2.2.0）: Bearer を検査しない。token 無し・2.1.0 の schema の token つき・別の値のどれも通す。GET・DELETE は 405", async () => {
  const { h, url } = await boot({ a: def("A") });
  // 2.1.0 の center が launch に載せていた値（center の token からの HMAC）。2.1.0 の center から launch を受けた worker の openspec はこれを付けてくる
  const oldAuth = { authorization: `Bearer ${createHmac("sha256", TOKEN).update("bantou-schema-server/v1").digest("hex")}` };
  try {
    const none = await rpc(url, {}, "resources/list");
    assert.equal(none.status, 200, "token 無しで通る");
    assert.deepEqual(none.json!.result.resources.map((r: { name: string }) => r.name), ["a"]);
    const withOld = await rpc(url, oldAuth, "resources/list");
    assert.equal(withOld.status, 200, "2.1.0 の schema の token つきでも通る");
    assert.deepEqual(withOld.json, none.json);
    assert.equal((await rpc(url, { authorization: "Bearer nope" }, "resources/list")).status, 200);
    assert.equal((await rpc(url, { authorization: `Bearer ${TOKEN}` }, "resources/read", { uri: "schema:///schemas/a" })).status, 200);
    assert.equal((await fetch(url)).status, 405);
    assert.equal((await fetch(url, { method: "DELETE", headers: oldAuth })).status, 405);
    // /mcp の認証は変わらない（token 無し・2.1.0 の schema の token では 401）
    for (const headers of [{}, oldAuth]) {
      const r = await fetch(`http://127.0.0.1:${h.port}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: ACCEPT, ...headers }, body: "{}" });
      assert.equal(r.status, 401);
    }
  } finally {
    await h.close();
  }
});

test("schema server: loopback の待受では Host が自分宛でない呼び出し（DNS rebinding）は 403", async () => {
  const { h, port, auth } = await boot({ a: def("A") });
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path: SCHEMA_MCP_PATH, method: "POST", headers: { ...auth, host: "evil.example", "content-type": "application/json", accept: ACCEPT } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
    });
    assert.equal(status, 403);
  } finally {
    await h.close();
  }
});

test("schema server: stateless・JSON 応答（session id も SSE も無い）。initialize を通さなくても resources/list に答える。capability は resources", async () => {
  const { h, url, auth } = await boot({ a: def("A") });
  try {
    const l = await rpc(url, auth, "resources/list");
    assert.match(l.type, /^application\/json/);
    assert.equal(l.sid, null);
    const i = await rpc(url, auth, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.equal(i.status, 200);
    assert.match(i.type, /^application\/json/);
    assert.equal(i.sid, null);
    assert.deepEqual(Object.keys(i.json!.result.capabilities), ["resources"]);
  } finally {
    await h.close();
  }
});

test("schema server: resources/list は全件を 1 回の応答で返す（名前の昇順・cursor 無し）。template の一覧は schema:///schemas/{name}", async () => {
  const names = ["b", "A", "a.b-c_d", "z9", ...Array.from({ length: 120 }, (_, i) => `n${String(i).padStart(3, "0")}`)];
  const { h, url, auth } = await boot(Object.fromEntries(names.map((n) => [n, def(n)])));
  try {
    const l = await rpc(url, auth, "resources/list");
    const got = l.json!.result.resources as { uri: string; name: string; mimeType: string }[];
    assert.equal(got.length, names.length);
    assert.equal(l.json!.result.nextCursor, undefined);
    assert.deepEqual(got.map((r) => r.name), [...names].sort());
    for (const r of got) {
      assert.equal(r.uri, `schema:///schemas/${r.name}`);
      assert.equal(r.mimeType, "application/json");
    }
    const t = await rpc(url, auth, "resources/templates/list");
    assert.deepEqual(t.json!.result.resourceTemplates.map((x: { uriTemplate: string }) => x.uriTemplate), ["schema:///schemas/{name}"]);
  } finally {
    await h.close();
  }
});

test("schema server: resources/read は contents がちょうど 1 件。uri は要求と完全一致、mimeType は application/json、text は { name, schema, templates } の JSON", async () => {
  const yaml = "name: spec-driven\nartifacts:\n  - id: proposal\n    generates: proposal.md\n";
  const { h, url, auth } = await boot({ "Spec.driven-1_x": def(yaml, { "proposal.md": "# {{title}}\n", "sub/dir/t.md": "日本語\n" }), empty: def("") });
  try {
    const uri = "schema:///schemas/Spec.driven-1_x";
    const r = await rpc(url, auth, "resources/read", { uri });
    assert.equal(r.json!.result.contents.length, 1);
    const c = r.json!.result.contents[0];
    assert.equal(c.uri, uri);
    assert.equal(c.mimeType, "application/json");
    assert.deepEqual(JSON.parse(c.text), { name: "Spec.driven-1_x", schema: yaml, templates: { "proposal.md": "# {{title}}\n", "sub/dir/t.md": "日本語\n" } });
    const e = await rpc(url, auth, "resources/read", { uri: "schema:///schemas/empty" });
    assert.deepEqual(JSON.parse(e.json!.result.contents[0].text), { name: "empty", schema: "", templates: {} });
  } finally {
    await h.close();
  }
});

test("schema server: 無い名前・規則外の名前（正規化も別の schema を返す事もしない）・template に合わない URI は -32002（data.uri）", async () => {
  const { h, url, auth } = await boot({ a: def("A"), "a-b": def("AB"), A: def("UP"), "-x": def("X") as GuardrailSchema });
  try {
    // 保存側に規則外の名前が混ざっていても返さない（"-x" は guardrailSchemasOf を通らない source でも read しない）
    for (const uri of [
      "schema:///schemas/none",
      "schema:///schemas/a%2Db", // 規則外（% を含む）。a-b に decode して返さない
      "schema:///schemas/a b",
      "schema:///schemas/-x",
      "schema:///schemas/.a",
      "schema:///schemas/a/b",
      "schema:///schemas/a?x=1",
      "schema:///schemas/a#f",
      "schema:///schemas/",
      "schema:///schemas/a/",
      "schema:///schemas//a",
      "schema:///schemas/../a",
      "schema:///schemas/%61",
      "schema:///schemas/a\n",
      "schema://schemas/a",
      "schema:///other/a",
      "file:///schemas/a",
    ]) {
      const r = await rpc(url, auth, "resources/read", { uri });
      assert.equal(r.json!.error?.code, -32002, uri);
      assert.deepEqual(r.json!.error.data, { uri }, uri);
      assert.equal(r.json!.result, undefined, uri);
    }
    // 大文字小文字は別の名前
    assert.equal(JSON.parse((await rpc(url, auth, "resources/read", { uri: "schema:///schemas/A" })).json!.result.contents[0].text).schema, "UP");
    assert.equal(JSON.parse((await rpc(url, auth, "resources/read", { uri: "schema:///schemas/a" })).json!.result.contents[0].text).schema, "A");
  } finally {
    await h.close();
  }
});

test("schema server: 足した・消した定義が center の再起動なしで list / read に反映される（設定 file から読み直す）", async () => {
  const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "schema-src-"));
  const file = join(dir, "center-settings.json");
  const lines: string[] = [];
  const src = schemaSourceFromFile(file, (m) => lines.push(m));
  const h = await startHttpServer({ createServer: () => new McpServer({ name: "x", version: "0" }), schemas: src, port: 0, bind: "127.0.0.1", token: TOKEN, log: () => {} });
  const url = `http://127.0.0.1:${h.port}${SCHEMA_MCP_PATH}`;
  const auth: Record<string, string> = {};
  const list = async () => ((await rpc(url, auth, "resources/list")).json!.result.resources as { name: string }[]).map((r) => r.name);
  const read = async (n: string) => (await rpc(url, auth, "resources/read", { uri: `schema:///schemas/${n}` })).json!;
  try {
    assert.deepEqual(await list(), [], "file が無ければ空");
    await writeFile(file, JSON.stringify({ instructions: "x", mcpServers: { secret: { command: "x" } }, guardrailSchemas: { a: def("A1") } }));
    assert.deepEqual(await list(), ["a"]);
    assert.equal(JSON.parse((await read("a")).result.contents[0].text).schema, "A1");
    await writeFile(file, JSON.stringify({ guardrailSchemas: { a: def("A22 longer"), b: def("B", { "t.md": "T" }) } }));
    assert.deepEqual(await list(), ["a", "b"]);
    assert.equal(JSON.parse((await read("a")).result.contents[0].text).schema, "A22 longer");
    await writeFile(file, JSON.stringify({ guardrailSchemas: { b: def("B", { "t.md": "T" }) } }));
    assert.deepEqual(await list(), ["b"]);
    assert.equal((await read("a")).error.code, -32002, "消した定義は返らない");
    // 他の設定（mcpServers など）は応答に出ない
    assert.doesNotMatch(JSON.stringify(await read("b")) + JSON.stringify(await rpc(url, auth, "resources/list")), /secret|command|instructions/);
    // 壊れた file は空（fail closed）。理由の種類だけ log に出る
    await writeFile(file, "{ not json");
    assert.deepEqual(await list(), []);
    assert.ok(lines.some((l) => l.includes(file)));
  } finally {
    await h.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("schema server: 本物の MCP client（SDK）で listResources / readResource ができ、無い名前は -32002 の error になる", async () => {
  const { h, url, auth } = await boot({ s1: def("S1", { "x.md": "X" }) });
  const client = new Client({ name: "t", version: "0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: auth } }));
    assert.ok(client.getServerCapabilities()?.resources);
    assert.deepEqual((await client.listResources()).resources.map((r) => r.uri), ["schema:///schemas/s1"]);
    const r = await client.readResource({ uri: "schema:///schemas/s1" });
    assert.equal(r.contents.length, 1);
    assert.deepEqual(JSON.parse((r.contents[0] as { text: string }).text), { name: "s1", schema: "S1", templates: { "x.md": "X" } });
    await assert.rejects(client.readResource({ uri: "schema:///schemas/zz" }), (e: { code?: number; data?: unknown }) => e.code === -32002 && JSON.stringify(e.data) === JSON.stringify({ uri: "schema:///schemas/zz" }));
  } finally {
    await client.close().catch(() => {});
    await h.close();
  }
});

test("launchSchemaOf: host は ws と同じ元、port は http の port、headers（Authorization）は無い。port が null・host 未決定は undefined", () => {
  const want = (url: string) => ({ type: "http", url });
  assert.deepEqual(launchSchemaOf({ bind: "127.0.0.1", publicHost: "10.0.0.5", port: 7910 }), want(`http://10.0.0.5:7910${SCHEMA_MCP_PATH}`));
  assert.deepEqual(launchSchemaOf({ bind: "192.168.1.9", port: 7910 }), want(`http://192.168.1.9:7910${SCHEMA_MCP_PATH}`));
  assert.deepEqual(launchSchemaOf({ bind: "0.0.0.0", publicHost: "fd00::5", port: 1 }), want(`http://[fd00::5]:1${SCHEMA_MCP_PATH}`));
  // http で待ち受けていない（port 未確定）
  assert.equal(launchSchemaOf({ bind: "192.168.1.9", port: null }), undefined);
  // host が決まらない（loopback の bind で publicHost 無し / wildcard の bind で interface に候補が無い）
  assert.equal(launchSchemaOf({ bind: "127.0.0.1", port: 7910 }), undefined);
  assert.equal(launchSchemaOf({ bind: "0.0.0.0", port: 7910, interfaces: () => ({}) }), undefined);
  // wildcard の bind で publicHost 無し: launch の ws と同じ 1 個（候補の先頭）
  const interfaces = () => ({ en0: [{ address: "192.168.1.200", family: "IPv4", internal: false }] });
  assert.deepEqual(launchSchemaOf({ bind: "0.0.0.0", port: 7910, interfaces }), want(`http://192.168.1.200:7910${SCHEMA_MCP_PATH}`));
});

test("discovery: launch の schema（schemaDiscoveryOf）は { type: http, url } で、headers を持たない（protocol 2.2.0）", () => {
  const o = schemaDiscoveryOf("http://10.0.0.5:7910/mcp/schemas");
  assert.deepEqual(o, { type: "http", url: "http://10.0.0.5:7910/mcp/schemas" });
  assert.ok(isSchemaDiscovery(o), "2.2.0 の guard を通る");
});

test("withSchemaSource: query schemaSource を付ける。既に在れば center の値で置き換える。取得元が無ければ付けない", () => {
  const src = "http://10.0.0.5:7910/mcp/schemas";
  const got = new URL(withSchemaSource("http://10.0.0.7:8080/mcp", src));
  assert.equal(got.origin + got.pathname, "http://10.0.0.7:8080/mcp");
  assert.equal(got.searchParams.get("schemaSource"), src);
  // 利用者の設定の見本の値
  const sample = new URL(withSchemaSource("http://127.0.0.1:3000/mcp?schemaSource=http://localhost:4100/mcp&x=1", src));
  assert.deepEqual(sample.searchParams.getAll("schemaSource"), [src]);
  assert.equal(sample.searchParams.get("x"), "1");
  assert.equal(withSchemaSource("http://10.0.0.7:8080/mcp?schemaSource=http://localhost:4100/mcp", undefined), "http://10.0.0.7:8080/mcp?schemaSource=http://localhost:4100/mcp");
});

/** 偽の openspec-mcp: 接続 URL の query schemaSource を読み、その url の schema の MCP server に問い合わせて、読んだ schema を返す。 */
async function fakeOpenspec(): Promise<{ server: HttpServer; url: string; calls: string[]; headers: Record<string, string | string[] | undefined>[] }> {
  const calls: string[] = [];
  const headers: Record<string, string | string[] | undefined>[] = [];
  const server = createHttpServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const src = u.searchParams.get("schemaSource");
    headers.push(req.headers);
    void (async () => {
      if (src === null) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ discovery: false }));
        return;
      }
      calls.push(src);
      const client = new Client({ name: "fake-openspec", version: "0" });
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(src)));
        const out = await client.readResource({ uri: `schema:///schemas/${u.searchParams.get("name") ?? ""}` });
        res.writeHead(200, { "content-type": "application/json" }).end((out.contents[0] as { text: string }).text);
      } catch (e) {
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: String(e) }));
      } finally {
        await client.close().catch(() => {});
      }
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, calls, headers };
}

test("つなぎ（偽の openspec-mcp）: applyOpenspec が作る接続 URL の schemaSource から schema を読める。利用者の設定の見本の値（?schemaSource=http://localhost:4100/mcp）のままでも center の URL になる。x-schema-discovery の header・env は無い", async () => {
  const center = await boot({ "spec-driven": def("name: spec-driven\n", { "proposal.md": "P" }) });
  const fake = await fakeOpenspec();
  try {
    const mcp = buildSessionMcp(connectionsFromSettings({}, []).data, { get: () => undefined }, "s1");
    const schema = schemaDiscoveryOf(`http://127.0.0.1:${center.port}${SCHEMA_MCP_PATH}`);
    applyOpenspec(mcp, { openspecUrl: `${fake.url.slice(0, -1)}/mcp?schemaSource=http://localhost:4100/mcp`, schema });
    const entry = mcp.servers[OPENSPEC_SERVER_KEY] as { type: string; url: string; headers?: unknown };
    assert.equal(entry.headers, undefined);
    assert.equal(new URL(entry.url).searchParams.get("schemaSource"), schema.url);
    assert.ok(!JSON.stringify(mcp).toLowerCase().includes("x-schema-discovery"));
    assert.ok(!("BANTOU_SCHEMA_DISCOVERY" in (mcp as { env?: Record<string, string> }).env!));
    const r = await fetch(`${entry.url}&name=spec-driven`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { name: "spec-driven", schema: "name: spec-driven\n", templates: { "proposal.md": "P" } });
    assert.deepEqual(fake.calls, [schema.url]);
    assert.equal(fake.headers[0]!["x-schema-discovery"], undefined);
  } finally {
    await new Promise<void>((r) => fake.server.close(() => r()));
    await center.h.close();
  }
});

test("applyOpenspec: openspecUrl があれば session の MCP 設定に openspec が入り、接続 URL の schemaSource は launchSchemaOf の url。allow に mcp__openspec__* が入る", () => {
  const schema = launchSchemaOf({ bind: "192.168.1.9", port: 7910 });
  const mcp = buildSessionMcp(connectionsFromSettings({}, []).data, { get: () => undefined }, "s1");
  applyOpenspec(mcp, { openspecUrl: "http://10.0.0.7:8080/mcp", schema });
  const entry = mcp.servers[OPENSPEC_SERVER_KEY] as { type: string; url: string };
  assert.equal(entry.type, "http");
  assert.equal(new URL(entry.url).searchParams.get("schemaSource"), `http://192.168.1.9:7910${SCHEMA_MCP_PATH}`);
  assert.ok(mcp.allow.includes("mcp__openspec__*"));
  assert.ok(!JSON.stringify(mcp.servers).includes(TOKEN));
});

test("applyOpenspec: openspecUrl が無ければ入らない。schema が決まらない時は schemaSource を付けない（設定の値のまま）", () => {
  const schema = launchSchemaOf({ bind: "192.168.1.9", port: 7910 });
  const none = buildSessionMcp(connectionsFromSettings({}, []).data, { get: () => undefined }, "s1");
  applyOpenspec(none, { openspecUrl: undefined, schema });
  applyOpenspec(none, { openspecUrl: "", schema });
  assert.deepEqual(none.servers, {});
  assert.deepEqual(none.allow, []);
  assert.deepEqual(none.env, {});
  const noSchema = buildSessionMcp(connectionsFromSettings({}, []).data, { get: () => undefined }, "s1");
  applyOpenspec(noSchema, { openspecUrl: "http://10.0.0.7:8080/mcp", schema: launchSchemaOf({ bind: "127.0.0.1", port: 7910 }) });
  assert.deepEqual(noSchema.servers[OPENSPEC_SERVER_KEY], { type: "http", url: "http://10.0.0.7:8080/mcp" });
  assert.ok(noSchema.allow.includes("mcp__openspec__*"));
  assert.deepEqual(noSchema.env, {});
});

test("旧い参照: 利用者の mcpServers に ${BANTOU_SCHEMA_DISCOVERY} が残っていても、center は落ちない（env は置かない。参照はそのまま通り、center 側の展開は空文字）", () => {
  const { data, problems } = connectionsFromSettings({ mcpServers: { openspec: { type: "http", url: "http://10.0.0.7:8080/mcp", headers: { "x-schema-discovery": "${BANTOU_SCHEMA_DISCOVERY}" } } } }, []);
  assert.deepEqual(problems, []);
  const mcp = buildSessionMcp(data, { get: () => undefined }, "s1");
  assert.equal("BANTOU_SCHEMA_DISCOVERY" in mcp.env, false);
  assert.equal(expandEnvRefs("${BANTOU_SCHEMA_DISCOVERY}", mcp.env), "");
});
