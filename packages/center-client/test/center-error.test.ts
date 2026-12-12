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
    res.writeHead(reply.status, { "content-type": reply.ct });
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
