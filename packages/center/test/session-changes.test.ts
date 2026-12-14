import assert from "node:assert/strict";
import { test } from "node:test";
import type { StreamableHTTPClientTransportOptions } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { coalesceBySession, listSessionChanges, listSessionChangesWithStatus } from "../src/session-changes.js";

const url = "http://openspec.example/mcp";
type Fetch = NonNullable<StreamableHTTPClientTransportOptions["fetch"]>;

function mockMcp(result: { content: { type: "text"; text: string }[]; isError?: boolean }) {
  const calls: { method: string; params?: unknown }[] = [];
  const headers: Headers[] = [];
  const urls: string[] = [];
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init);
    urls.push(request.url);
    headers.push(request.headers);
    if (request.method === "GET") return new Response(null, { status: 405 });
    if (request.method === "DELETE") {
      calls.push({ method: "DELETE" });
      return new Response(null, { status: 204 });
    }
    const { method, id, params } = await request.json();
    calls.push({ method, ...(method === "tools/call" ? { params } : {}) });
    if (method === "initialize") {
      return Response.json({
        jsonrpc: "2.0", id, result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "openspec-mcp", version: "1" },
        },
      }, { headers: { "mcp-session-id": "mock-session" } });
    }
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.equal(method, "tools/call");
    return Response.json({ jsonrpc: "2.0", id, result });
  };
  return { fetch, calls, headers, urls };
}

const textResult = (text: string) => ({ content: [{ type: "text" as const, text }] });

test("listSessionChanges returns one row per request that has a change, in the order of the list", async () => {
  const mock = mockMcp(textResult(JSON.stringify({
    requirements: [
      { id: "a", change: "upgrade-mini10-broker", status: "todo" },
      { id: "b", status: "doing" },
      { id: "c", change: "", status: "plan" },
      { id: "d", change: "another-change", status: "plan" },
      { id: "e", change: "upgrade-mini10-broker", status: "doing", title: "ブローカー更新" },
    ],
  })));
  const schema = { type: "http" as const, url: "http://example.test/mcp/schemas" };
  assert.deepEqual(await listSessionChanges("Work_1-x", { url, schema, fetch: mock.fetch }), [
    { requirementId: "a", name: "upgrade-mini10-broker" },
    { requirementId: "d", name: "another-change" },
    { requirementId: "e", name: "upgrade-mini10-broker", title: "ブローカー更新" },
  ]);
  assert.deepEqual(mock.calls, [
    { method: "initialize" },
    { method: "notifications/initialized" },
    {
      method: "tools/call",
      params: {
        name: "list",
        arguments: {
          store: "Work_1-x",
          artifact: "requirement",
          filter: { key: "status", value: "draft", not: true },
        },
      },
    },
    { method: "DELETE" },
  ]);
  assert.equal(mock.headers[0].has("x-schema-discovery"), false);
  assert.equal(mock.urls[0], `${url}?schemaSource=${encodeURIComponent(schema.url)}`);
  assert.equal(mock.headers.at(-1)?.get("mcp-session-id"), "mock-session");
});

test("listSessionChanges returns an empty array for zero changes", async () => {
  const mock = mockMcp(textResult(JSON.stringify({ requirements: [] })));
  assert.deepEqual(await listSessionChanges("empty", { url, fetch: mock.fetch }), []);
  assert.equal(mock.urls[0], url);
});

test("listSessionChanges: openspecUrl の見本の schemaSource は center の URL で置き換わる", async () => {
  const mock = mockMcp(textResult(JSON.stringify({ requirements: [] })));
  const schema = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas" };
  await listSessionChanges("s", { url: `${url}?schemaSource=http://localhost:4100/mcp`, schema, fetch: mock.fetch });
  assert.deepEqual(new URL(mock.urls[0]!).searchParams.getAll("schemaSource"), [schema.url]);
});

test("listSessionChanges rejects missing settings without connecting", async () => {
  const fetch: Fetch = async () => assert.fail("unexpected connection");
  await assert.rejects(listSessionChanges("work", { fetch }), /openspecUrl/);
});

test("listSessionChanges rejects an MCP connection failure", async () => {
  const failure = new TypeError("fetch failed");
  const fetch: Fetch = async () => { throw failure; };
  await assert.rejects(listSessionChanges("work", { url, fetch }), { cause: failure });
});

test("listSessionChanges rejects tool errors and still terminates the MCP session", async () => {
  const mock = mockMcp({ ...textResult("store is unavailable"), isError: true });
  await assert.rejects(listSessionChanges("work", { url, fetch: mock.fetch }), /list がエラー/);
  assert.deepEqual(mock.calls.at(-1), { method: "DELETE" });
});

test("listSessionChanges rejects malformed JSON and invalid response shapes", async () => {
  for (const text of ["{", "{}", '{"requirements":[{"change":null}]}', '{"requirements":[{"change":1}]}']) {
    const mock = mockMcp(textResult(text));
    await assert.rejects(listSessionChanges("work", { url, fetch: mock.fetch }), /一覧を読み取れません/);
  }
});

test("listSessionChanges accepts a null title from the list (a null title no longer fails the whole list)", async () => {
  const mock = mockMcp(textResult(JSON.stringify({
    requirements: [
      { id: "a", change: "c1", title: null, status: "todo" },
      { id: "b", title: null, status: "todo" },
      { id: "c", change: "c2", title: "T2", status: "doing" },
    ],
  })));
  assert.deepEqual(await listSessionChanges("s", { url, fetch: mock.fetch }), [{ requirementId: "a", name: "c1" }, { requirementId: "c", name: "c2", title: "T2" }]);
});

test("listSessionChangesWithStatus: two requests of one change are two rows and their statuses are not combined", async () => {
  const mock = mockMcp(textResult(JSON.stringify({
    requirements: [
      { id: "a", change: "mixed", status: "done", title: "A" },
      { id: "b", change: "other", status: "todo" },
      { id: "c", change: "mixed", status: "doing", title: "C" },
      { id: "d", change: "mixed", status: "plan" },
      { id: "e", change: "other", status: "done" },
    ],
  })));
  assert.deepEqual(await listSessionChangesWithStatus("s", { url, fetch: mock.fetch }), [
    { requirementId: "a", name: "mixed", title: "A", status: "done" },
    { requirementId: "b", name: "other", status: "todo" },
    { requirementId: "c", name: "mixed", title: "C", status: "doing" },
    { requirementId: "d", name: "mixed", status: "plan" },
    { requirementId: "e", name: "other", status: "done" },
  ]);
});

test("listSessionChangesWithStatus: a request with no change does not show, and the list is asked for non-draft requirements only", async () => {
  const mock = mockMcp(textResult(JSON.stringify({
    requirements: [
      { id: "a", change: "has-change", status: "todo" },
      { id: "b", status: "todo" },
      { id: "c", change: "", status: "doing" },
    ],
  })));
  const rows = await listSessionChangesWithStatus("s", { url, fetch: mock.fetch });
  const called = mock.calls.find((call) => call.method === "tools/call");
  assert.deepEqual((called?.params as { arguments: unknown }).arguments, {
    store: "s", artifact: "requirement", filter: { key: "status", value: "draft", not: true },
  });
  // a draft is left out by that filter of the list (the mock does not filter); a request with no change is left out here
  assert.deepEqual(rows.map((row) => row.requirementId), ["a"]);
});

test("listSessionChangesWithStatus: an unknown status is null (left out), a missing one too", async () => {
  const mock = mockMcp(textResult(JSON.stringify({
    requirements: [
      { id: "a", change: "c1", status: "blocked" },
      { id: "b", change: "c2", status: 3 },
      { id: "c", change: "c3", title: "T3" },
      { id: "d", change: "c4", status: null },
    ],
  })));
  assert.deepEqual(await listSessionChangesWithStatus("s", { url, fetch: mock.fetch }), [
    { requirementId: "a", name: "c1" },
    { requirementId: "b", name: "c2" },
    { requirementId: "c", name: "c3", title: "T3" },
    { requirementId: "d", name: "c4" },
  ]);
});

test("listSessionChangesWithStatus: a row with no id is an unreadable list", async () => {
  const mock = mockMcp(textResult(JSON.stringify({ requirements: [{ change: "c1", status: "todo" }] })));
  await assert.rejects(listSessionChangesWithStatus("s", { url, fetch: mock.fetch }), /一覧を読み取れません/);
});

test("coalesceBySession: concurrent asks for the same session share one list call; a later ask calls again", async () => {
  let calls = 0;
  const pending: ((value: string[]) => void)[] = [];
  const list = coalesceBySession((session: string) => {
    calls++;
    return new Promise<string[]>((resolve) => pending.push((value) => resolve([session, ...value])));
  });
  const a = list("s");
  const b = list("s");
  const other = list("t");
  assert.equal(calls, 2);
  pending[0]!(["x"]);
  pending[1]!([]);
  assert.deepEqual(await a, ["s", "x"]);
  assert.deepEqual(await b, ["s", "x"]);
  assert.deepEqual(await other, ["t"]);
  const c = list("s");
  assert.equal(calls, 3);
  pending[2]!([]);
  assert.deepEqual(await c, ["s"]);
});

test("coalesceBySession: a failure reaches every waiting ask and is not kept for the next one", async () => {
  let calls = 0;
  const list = coalesceBySession(async (_session: string) => {
    calls++;
    if (calls === 1) throw new Error("down");
    return ["ok"];
  });
  const results = await Promise.allSettled([list("s"), list("s")]);
  assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected"]);
  assert.deepEqual(await list("s"), ["ok"]);
  assert.equal(calls, 2);
});
