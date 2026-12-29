// The settled tracker between the real Host and its deps (#183), driven as a View would over an in-memory transport.
// Synthetic values only: no Panel, no real adapter, no Center, no secret. The Host is api/mcp-app-host.ts as it is.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createMcpAppHost, type McpAppHostDeps } from "../api/mcp-app-host";
import { withMcpAppSettled } from "../api/mcp-app-settled-deps";
import type { McpAppSettled } from "../api/mcp-app-settled";

const contract = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "center", "test", "fixtures", "mcp-apps", "contract.json"), "utf8"));
const unwrap = (v: any) => v?.response ?? v;
const TOOLS = unwrap(contract.tools.ok).tools;
const OPEN = unwrap(contract.open.ok);
const SID = "app-0001";
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

interface Answer { status: string; result: unknown }
const ok = (structuredContent?: Record<string, unknown>): Answer => ({
  status: "OK",
  result: { content: [{ type: "text", text: "text-secret" }], ...(structuredContent ? { structuredContent } : {}), _meta: { view: { message: "message-secret" } } },
});
const DONE = ok({ agent: "agent-x", state: "done" });
const CANCELLED = ok({ state: "failed", error: { code: "auth_cancelled" } });
const FAILED = ok({ state: "failed", error: { code: "auth_other", message: "message-secret" } });
const PENDING = ok({ state: "pending" });
const NO_STATE = ok();

async function setup(requestId: string | null, answer: (name: string) => Answer | Promise<Answer>) {
  const seen: McpAppSettled[] = [];
  const log = { calls: [] as any[], closes: [] as string[] };
  const settled = withMcpAppSettled(
    {
      callTool: async (sid: string, callId: string, name: string, args: unknown, origin: "USER" | "VIEW") => {
        log.calls.push({ sid, callId, name, args, origin });
        return answer(name);
      },
      close: async (sid: string) => void log.closes.push(sid),
    },
    requestId,
    (s) => void seen.push(s),
  );
  let n = 0;
  const deps = {
    callTool: settled.callTool,
    readResource: async () => contract.read.ok.response ?? contract.read.ok,
    cancel: async () => {},
    close: settled.close,
    dropView: () => {},
    confirmViewTool: async () => true,
    confirmOpenLink: async () => true,
    openExternal: async () => {},
    onHeight: () => {},
    onStatus: () => {},
    onLog: () => {},
    newCallId: () => `call-${++n}`,
  } as unknown as McpAppHostDeps;
  const host = createMcpAppHost({ appSessionId: SID, resource: OPEN.resource, tools: TOOLS, platform: "desktop" }, deps);
  const [hostT, viewT] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (m: any) => void>();
  viewT.onmessage = (m: any) => {
    if (m.method === undefined) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.id !== undefined) void viewT.send({ jsonrpc: "2.0", id: m.id, result: {} });
  };
  await viewT.start();
  await host.connect(hostT);
  let id = 1;
  const rq = (method: string, params: unknown) => {
    const my = id++;
    const done = new Promise<any>((res) => waiting.set(my, res));
    void viewT.send({ jsonrpc: "2.0", id: my, method, params } as any);
    return done;
  };
  await rq("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "fixture-counter", version: "0.0.1" }, appCapabilities: {} });
  await viewT.send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} } as any);
  await tick();
  return { host, seen, log, rq };
}

describe("MCP Apps host with the settled tracker: synthetic end to end", () => {
  test("a user run that ends done: completed once, and the later close adds nothing", async () => {
    const s = await setup("parent-1", () => DONE);
    await s.host.runTool("show_counter", {});
    await tick();
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "completed" }]);
    assert.equal(s.log.calls[0].origin, "USER");
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "completed" }]);
    assert.deepEqual(s.log.closes, [SID]);
  });

  test("a tool call from the View that ends auth_cancelled: cancelled once", async () => {
    const s = await setup("parent-1", () => CANCELLED);
    const r = await s.rq("tools/call", { name: "increment", arguments: {} });
    await tick();
    assert.equal(s.log.calls.length, 1);
    assert.equal(s.log.calls[0].origin, "VIEW");
    assert.deepEqual(r.result, CANCELLED.result);
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "cancelled" }]);
  });

  test("another failure code: failed once", async () => {
    const s = await setup("parent-1", () => FAILED);
    await s.host.runTool("show_counter", {});
    await tick();
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "failed" }]);
  });

  test("a transport answer that is not OK: failed once", async () => {
    const s = await setup("parent-1", () => ({ status: "TIMEOUT", result: null }));
    await Promise.resolve(s.host.runTool("show_counter", {})).catch(() => {});
    await tick();
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "failed" }]);
  });

  test("pending and no state are not an end; the close ends the request once", async () => {
    let i = 0;
    const s = await setup("parent-1", () => (i++ === 0 ? PENDING : NO_STATE));
    await s.host.runTool("show_counter", {});
    await s.host.runTool("show_counter", {});
    await tick();
    assert.deepEqual(s.seen, [] as McpAppSettled[]);
    await s.host.close();
    await tick();
    assert.equal(s.seen.length, 1);
    assert.equal(s.seen[0]!.requestId, "parent-1");
    assert.equal(s.seen[0]!.outcome, "closed");
    assert.deepEqual(s.log.closes, [SID]);
  });

  test("without a request id nothing is told, and the Host calls the same deps", async () => {
    const s = await setup(null, () => DONE);
    await s.host.runTool("show_counter", {});
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, []);
    assert.equal(s.log.calls.length, 1);
    assert.deepEqual(s.log.closes, [SID]);
  });

  test("the notices carry requestId and outcome only", async () => {
    const a = await setup("parent-1", () => DONE);
    await a.host.runTool("show_counter", { token: "arg-secret" });
    const b = await setup("parent-2", () => FAILED);
    await b.host.runTool("show_counter", {});
    await tick();
    const all = [...a.seen, ...b.seen];
    assert.equal(all.length, 2);
    for (const n of all) assert.deepEqual(Object.keys(n).sort(), ["outcome", "requestId"]);
    assert.ok(!/secret|agent-x|auth_other|app-0001/.test(JSON.stringify(all)));
  });
});
