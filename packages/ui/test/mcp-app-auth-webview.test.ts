// The auth view (#183) joined with the real Host and the settled tracker, driven as a View would over an in-memory transport.
// Synthetic values only: no Panel, no Tauri window, no real provider, no network, no secret. The auth view is a fake that records.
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
const REQ = "parent-1";
const URL_OK = "https://gitea.example/login/oauth/authorize?client_id=fixture&state=s1";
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

interface Over { authRequest?: boolean; authView?: "ok" | "throw" | "none"; linkOk?: boolean; requestId?: string | null; answer?: (name: string) => Answer | Promise<Answer> }

async function setup(over: Over = {}) {
  const seen: McpAppSettled[] = [];
  const log = { calls: [] as any[], closes: [] as string[], linkArgs: [] as unknown[][], browser: [] as unknown[][], authOpen: [] as unknown[][], authClose: [] as string[], viewAsks: [] as string[] };
  // The fake auth view: a label per window, as the desktop shell answers.
  let windows = 0;
  const view = {
    open: async (...a: unknown[]) => {
      log.authOpen.push(a);
      if (over.authView === "throw") throw new Error("no window");
      return `auth-webview-${++windows}`;
    },
    close: async (label: string) => void log.authClose.push(label),
  };
  const settled = withMcpAppSettled(
    {
      callTool: async (sid: string, callId: string, name: string, args: unknown, origin: "USER" | "VIEW") => {
        log.calls.push({ sid, callId, name, args, origin });
        return (over.answer ?? (() => PENDING))(name);
      },
      close: async (sid: string) => void log.closes.push(sid),
    },
    over.requestId === undefined ? (over.authRequest ? REQ : null) : over.requestId,
    (s) => void seen.push(s),
  );
  let n = 0;
  const deps = {
    callTool: settled.callTool,
    readResource: async () => contract.read.ok.response ?? contract.read.ok,
    cancel: async () => {},
    close: settled.close,
    dropView: () => {},
    confirmViewTool: async (name: string) => {
      log.viewAsks.push(name);
      return true;
    },
    confirmOpenLink: async (...a: unknown[]) => {
      log.linkArgs.push(a);
      return over.linkOk ?? true;
    },
    openExternal: async (...a: unknown[]) => void log.browser.push(a),
    ...((over.authView ?? "ok") === "none" ? {} : { openAuthView: async (...a: unknown[]) => void (await view.open(...a)) }),
    onHeight: () => {},
    onStatus: () => {},
    onLog: () => {},
    newCallId: () => `call-${++n}`,
  } as unknown as McpAppHostDeps;
  const host = createMcpAppHost({ appSessionId: SID, resource: OPEN.resource, tools: TOOLS, platform: "desktop", ...(over.authRequest ? { authRequest: true } : {}) }, deps);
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
  const link = (url: unknown) => rq("ui/open-link", { url });
  const refused = (m: any) => m.error !== undefined || m.result?.isError === true;
  return { host, seen, log, rq, link, refused };
}

describe("MCP Apps auth view: joined with the Host and the settled tracker", () => {
  test("an auth request opens the auth view only; an ordinary App opens the default browser only", async () => {
    const a = await setup({ authRequest: true });
    assert.ok(!a.refused(await a.link(URL_OK)));
    assert.deepEqual(a.log.linkArgs, [[URL_OK, "auth"]]);
    assert.deepEqual(a.log.authOpen, [[URL_OK]]);
    assert.equal(a.log.browser.length, 0);

    const b = await setup({});
    assert.ok(!b.refused(await b.link(URL_OK)));
    assert.deepEqual(b.log.linkArgs, [[URL_OK, "browser"]]);
    assert.deepEqual(b.log.browser, [[URL_OK]]);
    assert.equal(b.log.authOpen.length, 0);
    // An ordinary App has no request to end.
    await b.host.close();
    await tick();
    assert.deepEqual(b.seen, []);
  });

  test("completed: pending while the page is open, then done; one auth view, no browser, one notice", async () => {
    let i = 0;
    const s = await setup({ authRequest: true, answer: () => (i++ === 0 ? PENDING : DONE) });
    // The View starts the flow (pending), opens the page, then polls and gets done.
    await s.rq("tools/call", { name: "increment", arguments: {} });
    assert.ok(!s.refused(await s.link(URL_OK)));
    await tick();
    assert.deepEqual(s.seen, []);
    await s.rq("tools/call", { name: "increment", arguments: {} });
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "completed" }]);
    assert.equal(s.log.authOpen.length, 1);
    assert.equal(s.log.browser.length, 0);
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "completed" }]);
    assert.deepEqual(s.log.closes, [SID]);
  });

  for (const [name, answer, outcome] of [["cancelled", CANCELLED, "cancelled"], ["failed", FAILED, "failed"]] as const) {
    test(`${name} after the auth view was opened: ${outcome} once, and the browser is never used`, async () => {
      const s = await setup({ authRequest: true, answer: () => answer });
      assert.ok(!s.refused(await s.link(URL_OK)));
      await s.rq("tools/call", { name: "increment", arguments: {} });
      await tick();
      assert.deepEqual(s.seen, [{ requestId: REQ, outcome }]);
      assert.equal(s.log.authOpen.length, 1);
      assert.equal(s.log.browser.length, 0);
    });
  }

  test("a transport answer that is not OK: failed once, no browser", async () => {
    const s = await setup({ authRequest: true, answer: () => ({ status: "TIMEOUT", result: null }) });
    assert.ok(!s.refused(await s.link(URL_OK)));
    await Promise.resolve(s.host.runTool("show_counter", {})).catch(() => {});
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "failed" }]);
    assert.equal(s.log.browser.length, 0);
  });

  test("closed while still pending: closed once, no browser", async () => {
    const s = await setup({ authRequest: true, answer: () => PENDING });
    assert.ok(!s.refused(await s.link(URL_OK)));
    await s.rq("tools/call", { name: "increment", arguments: {} });
    await tick();
    assert.deepEqual(s.seen, []);
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "closed" }]);
    assert.deepEqual(s.log.closes, [SID]);
    assert.equal(s.log.authOpen.length, 1);
    assert.equal(s.log.browser.length, 0);
  });

  test("the auth view cannot be opened (none, or it fails): an error, no browser, and the request is not ended by it", async () => {
    const none = await setup({ authRequest: true, authView: "none" });
    assert.ok(none.refused(await none.link(URL_OK)));
    assert.equal(none.log.linkArgs.length, 0);
    const fails = await setup({ authRequest: true, authView: "throw" });
    assert.ok(fails.refused(await fails.link(URL_OK)));
    assert.deepEqual(fails.log.authOpen, [[URL_OK]]);
    await tick();
    for (const s of [none, fails]) {
      assert.equal(s.log.browser.length, 0);
      assert.deepEqual(s.seen, []);
    }
  });

  test("consent refused: nothing is opened, and the request is not ended by it", async () => {
    const s = await setup({ authRequest: true, linkOk: false });
    assert.ok(s.refused(await s.link(URL_OK)));
    await tick();
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.equal(s.log.authOpen.length, 0);
    assert.equal(s.log.browser.length, 0);
    assert.deepEqual(s.seen, []);
  });

  test("what leaves the Host: the href and the target, then requestId and outcome; nothing of the session, the arguments or the answer", async () => {
    const s = await setup({ authRequest: true, answer: () => DONE });
    const opened = await s.link(URL_OK);
    assert.deepEqual(opened.result, {});
    await s.rq("tools/call", { name: "increment", arguments: { token: "arg-secret" } });
    await tick();
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.deepEqual(s.log.authOpen, [[URL_OK]]);
    assert.equal(s.seen.length, 1);
    assert.deepEqual(Object.keys(s.seen[0]!).sort(), ["outcome", "requestId"]);
    const out = JSON.stringify([s.log.linkArgs, s.log.authOpen, s.log.browser, s.seen]);
    assert.ok(!/secret|agent-x|app-0001|call-\d/.test(out), out);
  });

  test("an auth request does not widen what is allowed: bad URLs and a tool the View may not call stay refused", async () => {
    const s = await setup({ authRequest: true, answer: () => PENDING });
    const long = "https://example.com/" + "a".repeat(2029);
    assert.equal(long.length, 2049);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "tauri://localhost/", "mcpappsandbox://localhost/", "https://user:pass@example.com/", long, ""]) {
      assert.ok(s.refused(await s.link(url)), url.slice(0, 40));
    }
    assert.equal(s.log.linkArgs.length, 0);
    assert.equal(s.log.authOpen.length, 0);
    assert.equal(s.log.browser.length, 0);

    assert.ok(s.refused(await s.rq("tools/call", { name: "model_only", arguments: {} })));
    await tick();
    assert.equal(s.log.calls.length, 0);
    assert.equal(s.log.viewAsks.length, 0);
    assert.deepEqual(s.seen, []);
  });
});
