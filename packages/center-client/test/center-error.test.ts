// A proxy in front of the center (a 502 with `dial tcp <address>`, an HTML page, a JSON of another shape) must not
// reach the browser: only the center's own error shape passes; anything else is the fixed sentence of the status.
// The fake "proxy" is an HTTP server on 127.0.0.1. Addresses in the bodies are documentation ones.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { after, test } from "node:test";
import { createGraphqlRelay, McpClient, postSession, TerminalError, uploadAttachment, type Target } from "../src/index.ts";

const ADDR = "192.0.2.1:7443";
const PROXY_BODIES: { name: string; ct: string; body: string }[] = [
  { name: "plain text with an address", ct: "text/plain", body: `dial tcp ${ADDR}: connect: connection refused` },
  { name: "HTML page", ct: "text/html", body: `<html><body><h1>502 Bad Gateway</h1><p>upstream ${ADDR} (center.example.invalid)</p></body></html>` },
  { name: "JSON of another shape", ct: "application/json", body: JSON.stringify({ message: `upstream ${ADDR} refused`, code: 502 }) },
  { name: "empty", ct: "text/plain", body: "" },
];
const FIXED = "center が誤りを返した（502）";
const leaks = (s: string) => s.includes("192.0.2.1") || s.includes("example.invalid") || s.includes("Bad Gateway") || s.includes("refused");

let reply: { status: number; ct: string; body: string } = { status: 502, ct: "text/plain", body: "" };
const server: Server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(reply.status, reply.ct ? { "content-type": reply.ct } : {});
    res.end(reply.body);
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => new Promise<void>((r) => server.close(() => r())));
const target: Target = { url: `${base}/mcp`, token: "tok-ABCDEF0123456789", source: "env" } as Target;
const silent = { info() {}, warn() {} };

const readAll = async (r: Readable) => {
  const chunks: Buffer[] = [];
  for await (const c of r) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
};

for (const p of PROXY_BODIES) {
  test(`MCP: a proxy's ${p.name} answers only the fixed sentence of the status`, async () => {
    reply = { status: 502, ct: p.ct, body: p.body };
    const client = new McpClient({ logger: silent });
    await assert.rejects(client.callTool(target.url, undefined, "rc_list", {}), (e: Error) => e.message.includes(FIXED) && !leaks(e.message));
    assert.ok(!leaks(client.lastError() ?? ""));
  });

  test(`terminal input: a proxy's ${p.name} answers only the fixed sentence of the status`, async () => {
    reply = { status: 502, ct: p.ct, body: p.body };
    await assert.rejects(
      postSession({ target, session: "m", tail: "input", body: { data: "YQ==" } }),
      (e: Error) => e instanceof TerminalError && e.status === 502 && e.message === FIXED,
    );
  });

  test(`attachment: a proxy's ${p.name} answers only the fixed sentence of the status`, async () => {
    reply = { status: 502, ct: p.ct, body: p.body };
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    await assert.rejects(
      uploadAttachment({ target, session: "m", data: PNG, kind: "image/png" }),
      (e: Error) => e instanceof TerminalError && e.status === 502 && e.message === FIXED,
    );
  });

  test(`graphql: a proxy's ${p.name} answers only the fixed sentence of the status`, async () => {
    reply = { status: 502, ct: p.ct, body: p.body };
    const relay = createGraphqlRelay({ getTarget: async () => target, guard: false });
    const r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
    const text = await readAll(r.body);
    assert.equal(r.status, 502);
    assert.deepEqual(JSON.parse(text), { errors: [{ message: FIXED }] });
  });
}

test("graphql: a 2xx body that is neither JSON nor SSE does not pass", async () => {
  reply = { status: 200, ct: "text/html", body: `<html>${ADDR}</html>` };
  const relay = createGraphqlRelay({ getTarget: async () => target, guard: false });
  const r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
  const text = await readAll(r.body);
  assert.equal(r.status, 502);
  assert.ok(!leaks(text));
});

test("the center's own error shapes pass", async () => {
  reply = { status: 404, ct: "application/json", body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "session not found" }, id: null }) };
  const client = new McpClient({ logger: silent });
  await assert.rejects(client.callTool(target.url, undefined, "rc_list", {}), /session not found/);

  reply = { status: 404, ct: "application/json", body: JSON.stringify({ error: "session not found" }) };
  await assert.rejects(postSession({ target, session: "m", tail: "input", body: { data: "YQ==" } }), /center が 404 を返した: session not found/);
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await assert.rejects(uploadAttachment({ target, session: "m", data: PNG, kind: "image/png" }), /center が 404 を返した: session not found/);

  reply = { status: 400, ct: "application/json", body: JSON.stringify({ errors: [{ message: "session not found" }] }) };
  const relay = createGraphqlRelay({ getTarget: async () => target, guard: false });
  const r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
  assert.equal(r.status, 400);
  assert.deepEqual(JSON.parse(await readAll(r.body)), { errors: [{ message: "session not found" }] });
});

test("attachment: an unreadable 2xx answer is a fixed sentence (no JSON.parse text)", async () => {
  reply = { status: 200, ct: "text/plain", body: `not json ${ADDR}` };
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await assert.rejects(uploadAttachment({ target, session: "m", data: PNG, kind: "image/png" }), (e: Error) => e.message === "center の応答が読めない");
});

// ---- decided by the HTTP status: 401 / 403 / 5xx never pass any of the body, on all four paths ----
const PNG8 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const UNAUTH = "center が認証を断った（token を確かめる）";
const FORBID = "center が接続を断った（center の側の Host・Origin の許可を確かめる）";

/** The text each of the four paths gives the browser for the current `reply`. */
async function fourPaths(t: Target = target, mcpToken: string | undefined = undefined): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const client = new McpClient({ logger: silent });
  await client.callTool(t.url, mcpToken, "rc_list", {}).then(
    () => assert.fail("MCP passed"),
    (e: Error) => { out.mcp = e.message; },
  );
  await postSession({ target: t, session: "m", tail: "input", body: { data: "YQ==" } }).then(
    () => assert.fail("terminal passed"),
    (e: Error) => { out.terminal = e.message; },
  );
  await uploadAttachment({ target: t, session: "m", data: PNG8, kind: "image/png" }).then(
    () => assert.fail("attachment passed"),
    (e: Error) => { out.attachment = e.message; },
  );
  const relay = createGraphqlRelay({ getTarget: async () => t, guard: false });
  const r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
  out.graphql = await readAll(r.body);
  out.graphqlStatus = String(r.status);
  return out;
}

test("403 with the MCP SDK's `Invalid Host header: <host:port>` does not show the address", async () => {
  reply = { status: 403, ct: "application/json", body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: `Invalid Host header: ${ADDR}` }, id: null }) };
  const client = new McpClient({ logger: silent });
  await assert.rejects(client.callTool(target.url, undefined, "rc_list", {}), (e: Error) => e.message.includes(FORBID) && !leaks(e.message) && !e.message.includes("Invalid Host"));
  assert.ok(!leaks(client.lastError() ?? ""));
});

for (const c of [
  { status: 401, body: { error: "unauthorized" }, fixed: UNAUTH, word: "unauthorized" },
  { status: 403, body: { error: "forbidden host" }, fixed: FORBID, word: "forbidden" },
]) {
  test(`${c.status} ${JSON.stringify(c.body)}: the same fixed sentence on all four paths`, async () => {
    reply = { status: c.status, ct: "application/json", body: JSON.stringify(c.body) };
    const o = await fourPaths();
    assert.ok(o.mcp!.includes(c.fixed) && !o.mcp!.includes(c.word), o.mcp);
    assert.equal(o.terminal, c.fixed);
    assert.equal(o.attachment, c.fixed);
    assert.equal(o.graphqlStatus, String(c.status));
    assert.deepEqual(JSON.parse(o.graphql!), { errors: [{ message: c.fixed }] });
  });
}

for (const body of [{ error: `dial tcp ${ADDR}: connect: connection refused` }, { errors: [{ message: `dial tcp ${ADDR}` }] }]) {
  test(`502 ${JSON.stringify(body)}: no path shows the body`, async () => {
    reply = { status: 502, ct: "application/json", body: JSON.stringify(body) };
    const o = await fourPaths();
    for (const [k, v] of Object.entries(o)) assert.ok(!leaks(v) && !v.includes("dial tcp"), `${k}: ${v}`);
    assert.ok(o.mcp!.includes(FIXED));
    assert.equal(o.terminal, FIXED);
    assert.equal(o.attachment, FIXED);
    assert.deepEqual(JSON.parse(o.graphql!), { errors: [{ message: FIXED }] });
  });
}

test("409 in the center's shape passes on all four paths", async () => {
  reply = { status: 409, ct: "application/json", body: JSON.stringify({ error: "session not found" }) };
  const o = await fourPaths();
  assert.equal(o.terminal, "center が 409 を返した: セッションは動いていない");
  assert.equal(o.attachment, "center が 409 を返した: session not found");
  reply = { status: 409, ct: "application/json", body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "session not found" }, id: null }) };
  const client = new McpClient({ logger: silent });
  await assert.rejects(client.callTool(target.url, undefined, "rc_list", {}), /session not found/);
  reply = { status: 409, ct: "application/json", body: JSON.stringify({ errors: [{ message: "session not found" }] }) };
  const r = await createGraphqlRelay({ getTarget: async () => target, guard: false }).forward(JSON.stringify({ query: "{ x }" }), undefined);
  assert.equal(r.status, 409);
  assert.deepEqual(JSON.parse(await readAll(r.body)), { errors: [{ message: "session not found" }] });
});

test("a passing text has the token and the URL's userinfo masked (terminal input / resize, MCP 4xx)", async () => {
  const TOK = target.token!;
  const withUser: Target = { ...target, url: target.url.replace("http://", "http://alice:pw-SECRET9876@") } as Target;
  reply = { status: 400, ct: "application/json", body: JSON.stringify({ error: `bad ${TOK} at ${withUser.url}` }) };
  for (const tail of ["input", "resize"] as const) {
    const body = tail === "input" ? { data: "YQ==" } : { cols: 80, rows: 24 };
    await assert.rejects(postSession({ target: withUser, session: "m", tail, body }), (e: Error) => {
      assert.ok(e.message.startsWith("center が 400 を返した: bad "), e.message);
      assert.ok(!e.message.includes(TOK) && !e.message.includes("pw-SECRET9876"), e.message);
      return true;
    });
  }
  reply = { status: 400, ct: "application/json", body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: `bad ${TOK} at ${withUser.url}` }, id: null }) };
  const client = new McpClient({ logger: silent });
  await assert.rejects(client.callTool(withUser.url, TOK, "rc_list", {}), (e: Error) => {
    assert.ok(e.message.includes("bad "), e.message);
    assert.ok(!e.message.includes(TOK) && !e.message.includes("pw-SECRET9876"), e.message);
    return true;
  });
});

test("graphql: a 204 and a multipart/mixed 2xx pass", async () => {
  const relay = createGraphqlRelay({ getTarget: async () => target, guard: false });
  reply = { status: 204, ct: "", body: "" };
  let r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
  assert.equal(r.status, 204);
  assert.equal(await readAll(r.body), "");
  const mp = '\r\n---\r\ncontent-type: application/json\r\n\r\n{"data":{"x":1},"hasNext":false}\r\n-----\r\n';
  reply = { status: 200, ct: 'multipart/mixed; boundary="-"', body: mp };
  r = await relay.forward(JSON.stringify({ query: "{ x }" }), undefined);
  assert.equal(r.status, 200);
  assert.ok(r.headers["content-type"]!.startsWith("multipart/mixed"));
  assert.equal(await readAll(r.body), mp);
});

// ---- 3xx: only another 4xx (400..499 but 401 / 403) passes the body; a 3xx in the center's shape is the fixed sentence ----
for (const status of [302, 307]) {
  test(`${status} in the center's shape: the fixed sentence on all four paths`, async () => {
    const fixed = `center が誤りを返した（${status}）`;
    reply = { status, ct: "application/json", body: JSON.stringify({ error: `moved to ${ADDR}` }) };
    const o = await fourPaths();
    assert.equal(o.terminal, fixed);
    assert.equal(o.attachment, fixed);
    reply = { status, ct: "application/json", body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: `moved to ${ADDR}` }, id: null }) };
    const client = new McpClient({ logger: silent });
    await assert.rejects(client.callTool(target.url, undefined, "rc_list", {}), (e: Error) => e.message.includes(fixed) && !leaks(e.message));
    reply = { status, ct: "application/json", body: JSON.stringify({ errors: [{ message: `moved to ${ADDR}` }] }) };
    const r = await createGraphqlRelay({ getTarget: async () => target, guard: false }).forward(JSON.stringify({ query: "{ x }" }), undefined);
    assert.equal(r.status, status);
    assert.deepEqual(JSON.parse(await readAll(r.body)), { errors: [{ message: fixed }] });
  });
}
