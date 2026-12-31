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

import { createMcpAppAuthView, type McpAppAuthWebview } from "../api/mcp-app-auth-view";
interface Over { request?: boolean; authView?: "ok" | "throw" | "none"; linkOk?: boolean; requestId?: string | null; answer?: (name: string) => Answer | Promise<Answer> }

const OWNER = "owner-1";

// Joined as McpAppPanel joins them: the real auth view over a fake shell, the Host with the auth methods, and the settled
// tracker whose end closes the auth view.
async function setup(over: Over = {}) {
  const seen: McpAppSettled[] = [];
  const log = { calls: [] as any[], closes: [] as string[], linkArgs: [] as unknown[][], browser: [] as unknown[][], authOpen: [] as unknown[][], authClose: [] as string[], viewAsks: [] as string[] };
  // The fake shell: a label per window, as the desktop shell answers.
  let windows = 0;
  const webview: McpAppAuthWebview = {
    open: async (...a: unknown[]) => {
      log.authOpen.push(a);
      if (over.authView === "throw") throw new Error("no window");
      return `auth-webview-${++windows}`;
    },
    close: async (label: string) => void log.authClose.push(label),
    onClosed: async () => () => {},
  };
  const has = (over.authView ?? "ok") !== "none";
  const authView = createMcpAppAuthView(has ? webview : undefined, OWNER);
  const settled = withMcpAppSettled(
    {
      callTool: async (sid: string, callId: string, name: string, args: unknown, origin: "USER" | "VIEW") => {
        log.calls.push({ sid, callId, name, args, origin });
        return (over.answer ?? (() => PENDING))(name);
      },
      close: async (sid: string) => void log.closes.push(sid),
    },
    over.requestId === undefined ? (over.request ? REQ : null) : over.requestId,
    (s) => {
      authView.end();
      seen.push(s);
    },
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
      // The third argument is the signal of the View's request (#268): what leaves the Host is the first two.
      log.linkArgs.push(a.slice(0, 2));
      return over.linkOk ?? true;
    },
    openExternal: async (...a: unknown[]) => void log.browser.push(a),
    authView: has ? authView : undefined,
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
  const init = await rq("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "fixture-counter", version: "0.0.1" }, appCapabilities: {} });
  await viewT.send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} } as any);
  await tick();
  const link = (url: unknown) => rq("ui/open-link", { url });
  const authOpen = (aid: unknown, url: unknown) => rq("auth-webview/open", { id: aid, url });
  const authClose = (aid: unknown) => rq("auth-webview/close", { id: aid });
  const refused = (m: any) => m.error !== undefined || m.result?.isError === true;
  return { host, seen, log, rq, link, authOpen, authClose, refused, caps: init.result?.hostCapabilities };
}

describe("MCP Apps auth view: joined with the Host and the settled tracker", () => {
  test("the capability tells the View whether the shell has an auth view", async () => {
    assert.deepEqual((await setup({})).caps.experimental, { "auth-webview": { available: true } });
    assert.deepEqual((await setup({ authView: "none" })).caps.experimental, { "auth-webview": { available: false } });
  });

  test("auth-webview/open opens the auth view only; ui/open-link opens the default browser only", async () => {
    const a = await setup({ request: true });
    assert.deepEqual((await a.authOpen("a1", URL_OK)).result, {});
    assert.deepEqual(a.log.linkArgs, [[URL_OK, "auth"]]);
    assert.deepEqual(a.log.authOpen, [[URL_OK, OWNER]]);
    assert.equal(a.log.browser.length, 0);

    // The same App, an ordinary link: the default browser, also while an auth request is open.
    assert.ok(!a.refused(await a.link(URL_OK)));
    assert.deepEqual(a.log.linkArgs, [[URL_OK, "auth"], [URL_OK, "browser"]]);
    assert.deepEqual(a.log.browser, [[URL_OK]]);
    assert.equal(a.log.authOpen.length, 1);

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

  test("completed: pending while the page is open, then done; one auth view, closed by the end, no browser, one notice", async () => {
    let i = 0;
    const s = await setup({ request: true, answer: () => (i++ === 0 ? PENDING : DONE) });
    // The View starts the flow (pending), opens the page, then polls and gets done.
    await s.rq("tools/call", { name: "increment", arguments: {} });
    assert.deepEqual((await s.authOpen("a1", URL_OK)).result, {});
    await tick();
    assert.deepEqual(s.seen, []);
    assert.equal(s.log.authClose.length, 0);
    await s.rq("tools/call", { name: "increment", arguments: {} });
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "completed" }]);
    assert.equal(s.log.authOpen.length, 1);
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.equal(s.log.browser.length, 0);
    // After the end nothing more is opened.
    assert.ok((await s.authOpen("a2", URL_OK)).error !== undefined);
    assert.equal(s.log.authOpen.length, 1);
    assert.equal(s.log.browser.length, 0);
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "completed" }]);
    assert.deepEqual(s.log.closes, [SID]);
  });

  for (const [name, answer, outcome] of [["cancelled", CANCELLED, "cancelled"], ["failed", FAILED, "failed"]] as const) {
    test(`${name} after the auth view was opened: ${outcome} once, the window is closed, and the browser is never used`, async () => {
      const s = await setup({ request: true, answer: () => answer });
      assert.deepEqual((await s.authOpen("a1", URL_OK)).result, {});
      await s.rq("tools/call", { name: "increment", arguments: {} });
      await tick();
      assert.deepEqual(s.seen, [{ requestId: REQ, outcome }]);
      assert.equal(s.log.authOpen.length, 1);
      assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
      assert.equal(s.log.browser.length, 0);
    });
  }

  test("a transport answer that is not OK: failed once, the window is closed, no browser", async () => {
    const s = await setup({ request: true, answer: () => ({ status: "TIMEOUT", result: null }) });
    assert.deepEqual((await s.authOpen("a1", URL_OK)).result, {});
    await Promise.resolve(s.host.runTool("show_counter", {})).catch(() => {});
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "failed" }]);
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.equal(s.log.browser.length, 0);
  });

  test("closed while still pending: closed once, the window is closed, no browser", async () => {
    const s = await setup({ request: true, answer: () => PENDING });
    assert.deepEqual((await s.authOpen("a1", URL_OK)).result, {});
    await s.rq("tools/call", { name: "increment", arguments: {} });
    await tick();
    assert.deepEqual(s.seen, []);
    assert.equal(s.log.authClose.length, 0);
    await s.host.close();
    await tick();
    assert.deepEqual(s.seen, [{ requestId: REQ, outcome: "closed" }]);
    assert.deepEqual(s.log.closes, [SID]);
    assert.equal(s.log.authOpen.length, 1);
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.equal(s.log.browser.length, 0);
  });

  test("the View's close: the id of the open closes the window, another id does nothing, and the request is not ended by it", async () => {
    const s = await setup({ request: true, answer: () => PENDING });
    assert.deepEqual((await s.authOpen("a1", URL_OK)).result, {});
    assert.deepEqual((await s.authClose("other")).result, {});
    await tick();
    assert.equal(s.log.authClose.length, 0);
    assert.deepEqual((await s.authClose("a1")).result, {});
    await tick();
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.deepEqual((await s.authClose("a1")).result, {});
    await tick();
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.deepEqual(s.seen, []);
    assert.equal(s.log.closes.length, 0);
    assert.equal(s.log.browser.length, 0);
  });

  test("the auth view cannot be opened (none, or it fails): an error, no browser, and the request is not ended by it", async () => {
    const none = await setup({ request: true, authView: "none" });
    assert.ok((await none.authOpen("a1", URL_OK)).error !== undefined);
    // Without an auth view there is no consent either.
    assert.equal(none.log.linkArgs.length, 0);
    assert.equal(none.log.authOpen.length, 0);
    const fails = await setup({ request: true, authView: "throw" });
    const m = await fails.authOpen("a1", URL_OK);
    assert.ok(m.error !== undefined);
    assert.ok(!JSON.stringify(m).includes("no window"));
    assert.deepEqual(fails.log.authOpen, [[URL_OK, OWNER]]);
    await tick();
    for (const s of [none, fails]) {
      assert.equal(s.log.browser.length, 0);
      assert.deepEqual(s.seen, []);
    }
  });

  test("consent refused: nothing is opened, and the request is not ended by it", async () => {
    const s = await setup({ request: true, linkOk: false });
    assert.ok((await s.authOpen("a1", URL_OK)).error !== undefined);
    await tick();
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.equal(s.log.authOpen.length, 0);
    assert.equal(s.log.browser.length, 0);
    assert.deepEqual(s.seen, []);
  });

  test("what leaves the Host: the href and the target, the href and the owner, then requestId and outcome; nothing of the session, the id, the arguments or the answer", async () => {
    const s = await setup({ request: true, answer: () => DONE });
    const opened = await s.authOpen("id-secret-1", URL_OK);
    assert.deepEqual(opened.result, {});
    await s.rq("tools/call", { name: "increment", arguments: { token: "arg-secret" } });
    await tick();
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.deepEqual(s.log.authOpen, [[URL_OK, OWNER]]);
    assert.deepEqual(s.log.authClose, ["auth-webview-1"]);
    assert.equal(s.seen.length, 1);
    assert.deepEqual(Object.keys(s.seen[0]!).sort(), ["outcome", "requestId"]);
    const out = JSON.stringify([s.log.linkArgs, s.log.authOpen, s.log.authClose, s.log.browser, s.seen, opened]);
    assert.ok(!/secret|agent-x|app-0001|call-\d/.test(out), out);
  });

  test("the auth methods do not widen what is allowed: bad URLs and a tool the View may not call stay refused", async () => {
    const s = await setup({ request: true, answer: () => PENDING });
    const long = "https://example.com/" + "a".repeat(2029);
    assert.equal(long.length, 2049);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "tauri://localhost/", "mcpappsandbox://localhost/", "https://user:pass@example.com/", long, ""]) {
      assert.ok((await s.authOpen("a1", url)).error !== undefined, url.slice(0, 40));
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
