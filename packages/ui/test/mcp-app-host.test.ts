// The Host side of an MCP App (docs/design/mcp-apps-host.md chapter 6), driven as a View would over an in-memory transport.
// The Center's answers are the contract fixture (packages/center/test/fixtures/mcp-apps/contract.json).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createMcpAppHost, mcpAppHeight, mcpAppLinkHref, mcpAppResourceCsp, MCP_APP_MAX_HEIGHT, MCP_APP_MIN_HEIGHT, type McpAppHost, type McpAppHostDeps } from "../api/mcp-app-host";
import type { McpAppHostTheme } from "../api/mcp-app-theme";

const contract = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "center", "test", "fixtures", "mcp-apps", "contract.json"), "utf8"));
const unwrap = (v: any) => v?.response ?? v;
const TOOLS = unwrap(contract.tools.ok).tools;
const OPEN = unwrap(contract.open.ok);
const SID = "app-0001";
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

const byName = (name: string) =>
  name === "increment" ? contract.call.viewIncrement.response : name === "show_counter" ? contract.call.userShowCounter.response : name === "model_only" ? contract.call.viewModelOnly.response : contract.call.unknownTool.response;

interface Over { callTool?: (name: string, origin: string) => Promise<any> | any; viewOk?: boolean; viewGate?: Promise<boolean>; linkOk?: boolean; dropView?: () => void | Promise<void>; linkGate?: Promise<boolean>; authView?: "ok" | "throw"; platform?: "web" | "desktop"; realCallId?: boolean; theme?: McpAppHostTheme; tools?: any[]; settingsEntry?: string; beforeConnect?: (host: McpAppHost) => void; authForm?: { now: () => number; page: (sid: string, href: string) => Promise<string | null> } }

async function setup(over: Over = {}) {
  const log = { calls: [] as any[], reads: [] as string[], cancels: [] as string[], closes: [] as string[], viewAsks: [] as string[], linkAsks: [] as string[], opened: [] as string[], linkArgs: [] as unknown[][], authOpened: [] as unknown[][], authClosed: [] as unknown[][], heights: [] as number[], statuses: [] as string[], logs: [] as any[], forms: [] as string[], order: [] as string[] };
  let n = 0;
  // #268: the signal each consent was asked with (the View's request it is for).
  const signals = { view: [] as (AbortSignal | undefined)[], link: [] as (AbortSignal | undefined)[] };
  const deps: McpAppHostDeps = {
    callTool: async (sid, callId, name, args, origin) => {
      log.calls.push({ sid, callId, name, args, origin });
      return over.callTool ? over.callTool(name, origin) : byName(name);
    },
    readResource: async (_sid, uri) => {
      log.reads.push(uri);
      return contract.read.ok.response ?? contract.read.ok;
    },
    cancel: async (_sid, callId) => void log.cancels.push(callId),
    close: async (sid) => {
      log.closes.push(sid);
      log.order.push("mcpAppClose");
    },
    dropView: () => {
      log.order.push("dropView");
      return over.dropView?.();
    },
    confirmViewTool: async (name, _args, signal) => {
      log.viewAsks.push(name);
      signals.view.push(signal);
      return over.viewGate ?? over.viewOk ?? true;
    },
    confirmOpenLink: async (...a) => {
      log.linkAsks.push(a[0]);
      signals.link.push(a[2]);
      // The third argument is the signal of the View's request (#268): kept apart, what leaves the Host is the first two.
      log.linkArgs.push(a.slice(0, 2));
      return over.linkGate ?? over.linkOk ?? true;
    },
    openExternal: async (href) => void log.opened.push(href),
    // Absent unless asked for: a shell without an auth view (the web).
    ...(over.authView
      ? {
          authView: {
            open: async (...a: unknown[]) => {
              log.authOpened.push(a);
              if (over.authView === "throw") throw new Error("no window");
            },
            close: (...a: unknown[]) => void log.authClosed.push(a),
          },
        }
      : {}),
    ...(over.authForm ? { authForm: { ...over.authForm, go: (path: string) => void log.forms.push(path) } } : {}),
    onHeight: (px) => void log.heights.push(px),
    onStatus: (s) => void log.statuses.push(s),
    onLog: (level, data) => void log.logs.push({ level, data }),
    // Absent when asked for: the Host then makes the call id itself.
    ...(over.realCallId ? {} : { newCallId: () => `call-${++n}` }),
  };
  const host = createMcpAppHost({ appSessionId: SID, resource: OPEN.resource, tools: over.tools ?? TOOLS, settingsEntry: over.settingsEntry, platform: over.platform ?? "desktop", ...(over.theme ? { theme: over.theme } : {}) }, deps);
  const [hostT, viewT] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (m: any) => void>();
  const notes: any[] = [];
  const requests: any[] = [];
  viewT.onmessage = (m: any) => {
    if (m.method === undefined) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.id !== undefined) {
      requests.push(m);
      log.order.push(m.method);
      void viewT.send({ jsonrpc: "2.0", id: m.id, result: {} });
    } else notes.push(m);
  };
  await viewT.start();
  over.beforeConnect?.(host);
  await host.connect(hostT);
  let id = 1;
  const rqId = (method: string, params: unknown) => {
    const my = id++;
    const done = new Promise<any>((res) => waiting.set(my, res));
    void viewT.send({ jsonrpc: "2.0", id: my, method, params } as any);
    return { id: my, done };
  };
  const rq = (method: string, params: unknown) => rqId(method, params).done;
  const nt = (method: string, params: unknown) => viewT.send({ jsonrpc: "2.0", method, params } as any);
  const init = async () => {
    const r = await rq("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "fixture-counter", version: "0.0.1" }, appCapabilities: {} });
    await nt("ui/notifications/initialized", {});
    await tick();
    return r;
  };
  return { host, log, signals, notes, requests, rq, rqId, nextId: () => id, nt, init };
}

describe("MCP Apps host: pure helpers", () => {
  test("height: only a number, within the limits", () => {
    assert.equal(mcpAppHeight(10), MCP_APP_MIN_HEIGHT);
    assert.equal(mcpAppHeight(300.2), 301);
    assert.equal(mcpAppHeight(1e9), MCP_APP_MAX_HEIGHT);
    for (const v of [NaN, Infinity, -1, "300", null, undefined]) assert.equal(mcpAppHeight(v), null);
  });
  test("link: http / https only, no credentials", () => {
    assert.equal(mcpAppLinkHref("https://example.com/"), "https://example.com/");
    assert.equal(mcpAppLinkHref("http://example.com/a?b=1"), "http://example.com/a?b=1");
    for (const v of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "tauri://localhost/", "https://u:p@example.com/", "not a url", "", 1, null]) assert.equal(mcpAppLinkHref(v), null, String(v));
  });
  test("csp of the resource", () => {
    assert.equal(mcpAppResourceCsp(null), undefined);
    // The Center answers `resource.meta` as the content of `_meta.ui` (packages/center/test/mcp-apps.test.ts).
    assert.deepEqual(mcpAppResourceCsp({ csp: { connectDomains: ["https://a.example"] }, prefersBorder: true }), { connectDomains: ["https://a.example"] });
    assert.equal(mcpAppResourceCsp({ prefersBorder: true }), undefined);
    // Wrapped once more in `ui` is not the Center's shape: nothing is read from it.
    assert.equal(mcpAppResourceCsp({ ui: { csp: { connectDomains: ["https://a.example"] } } }), undefined);
    for (const v of [undefined, "csp", 1, []]) assert.equal(mcpAppResourceCsp(v), undefined);
  });
});

describe("MCP Apps host: the bridge", () => {
  test("opening and initializing call no tool; the host context carries nothing of the connection", async () => {
    const s = await setup();
    await s.nt("ui/notifications/sandbox-proxy-ready", {});
    await tick();
    const ready = s.notes.filter((m) => m.method === "ui/notifications/sandbox-resource-ready");
    assert.equal(ready.length, 1);
    assert.ok(ready[0].params.html.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;') || ready[0].params.html.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\''));
    assert.ok(ready[0].params.html.endsWith(OPEN.resource.html));
    assert.equal(ready[0].params.permissions, undefined);
    await s.nt("ui/notifications/sandbox-proxy-ready", {});
    await tick();
    assert.equal(s.notes.filter((m) => m.method === "ui/notifications/sandbox-resource-ready").length, 1);

    assert.equal(s.host.initialized, false);
    const r = await s.init();
    assert.equal(s.host.initialized, true);
    const res = r.result;
    assert.ok(res, JSON.stringify(r));
    assert.equal(res.hostCapabilities.message, undefined);
    assert.equal(res.hostCapabilities.updateModelContext, undefined);
    assert.equal(res.hostCapabilities.downloadFile, undefined);
    assert.ok(res.hostCapabilities.openLinks);
    assert.deepEqual(Object.keys(res.hostContext).sort(), ["availableDisplayModes", "displayMode", "platform"]);
    assert.deepEqual(res.hostContext.availableDisplayModes, ["inline"]);
    assert.ok(!JSON.stringify(res).includes(SID));
    assert.equal(s.log.calls.length, 0);
    assert.equal(s.log.reads.length, 0);
  });

  test("a tools/call of the View: consent once per tool, then origin VIEW", async () => {
    const s = await setup();
    await s.init();
    const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.deepEqual(a.result.structuredContent, { count: 1 });
    const b = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.ok(b.result);
    assert.deepEqual(s.log.viewAsks, ["increment"]);
    assert.deepEqual(s.log.calls.map((c) => [c.sid, c.name, c.origin, c.args]), [[SID, "increment", "VIEW", { by: 1 }], [SID, "increment", "VIEW", { by: 1 }]]);
    assert.notEqual(s.log.calls[0].callId, s.log.calls[1].callId);
  });

  // #274: the entry point and the start have the shape superbash declares; the names are made up.
  const uiTool = (name: string, uiResourceUri: string | null, visibility: string[], allowed = true) => ({ name, title: null, description: null, inputSchema: { type: "object" }, uiResourceUri, visibility, allowed, globalEntrypoint: name === "entry" });
  const SETTINGS_TOOLS = [
    uiTool("entry", "ui://s/settings", ["model", "app"]),
    uiTool("step", "ui://s/settings?part=1", ["app"]),
    uiTool("both", "ui://s/settings", ["model", "app"]),
    uiTool("other_screen", "ui://s/other", ["app"]),
    uiTool("no_ui", null, ["app"]),
    uiTool("not_ui", "https://s/settings", ["app"]),
    uiTool("model_step", "ui://s/settings", ["model"]),
    uiTool("denied_step", "ui://s/settings", ["app"], false),
  ];
  const okCall = () => ({ status: "OK", result: { content: [] } });

  test("#274: a settings App runs the app-only steps of its own screen and the entry point again without the consent, as origin VIEW", async () => {
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: okCall, viewOk: false });
    await s.init();
    for (const name of ["step", "entry"]) assert.ok((await s.rq("tools/call", { name, arguments: {} })).result, name);
    assert.deepEqual(s.log.viewAsks, []);
    assert.deepEqual(s.log.calls.map((c) => [c.sid, c.name, c.origin]), [[SID, "step", "VIEW"], [SID, "entry", "VIEW"]]);
  });

  test("#274: everything else in a settings App is asked for or refused as before, also after the View read that screen", async () => {
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: okCall, viewOk: false });
    await s.init();
    assert.ok((await s.rq("resources/read", { uri: "ui://s/other" })).result);
    for (const name of ["both", "other_screen", "no_ui", "not_ui", "unknown"]) assert.ok((await s.rq("tools/call", { name, arguments: {} })).error, name);
    assert.ok((await s.rq("tools/call", { name: "entry", arguments: { x: 1 } })).error);
    assert.deepEqual(s.log.viewAsks, ["both", "other_screen", "no_ui", "not_ui", "unknown", "entry"]);
    for (const name of ["model_step", "denied_step"]) assert.ok((await s.rq("tools/call", { name, arguments: {} })).error, name);
    assert.equal(s.log.viewAsks.length, 6);
    assert.equal(s.log.calls.length, 0);
  });

  // #290: what one press inside the View may open: the form that was in the result of the call it made, at once, once, and only when the
  // center knows it. `press` = the Sandbox page's word for the call that follows, as the transport gives it to the Host.
  const FORM = "http://127.0.0.1:7391/credential/form/abc123";
  const PAGE = "/api/mcp-auth/common/sb/credential/form/abc123";
  const formResult = (url: unknown = FORM, more: object = {}) => ({ status: "OK", result: { content: [], structuredContent: { status: "waiting", action: { type: "open", url } }, ...more } });
  const formApp = async (over: Over = {}, page: (sid: string, href: string) => Promise<string | null> = async () => PAGE) => {
    const clock = { t: 100_000 };
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: () => formResult(), linkOk: false, platform: "web", authForm: { now: () => clock.t, page }, ...over });
    await s.init();
    // press: true = a new press, a number = that press, false = none
    let presses = 0;
    const callId = (name = "step", press: boolean | number = true, args: object = {}) => {
      // the id the next request gets: the Sandbox page tells it before the request itself
      const probe = s.nextId();
      if (press !== false) s.host.userPressed(probe, press === true ? ++presses : press);
      return s.rqId("tools/call", { name, arguments: args });
    };
    return { s, clock, callId, call: (...a: Parameters<typeof callId>) => callId(...a).done, open: async (url = FORM) => (await s.rq("ui/open-link", { url })).result?.isError !== true };
  };
  type FormApp = Awaited<ReturnType<typeof formApp>>;
  const refused = async (what: string, over: Over, act: (x: FormApp) => Promise<unknown>, url = FORM) => {
    const x = await formApp(over);
    await act(x);
    assert.equal(await x.open(url), false, what);
    assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], [new URL(url).href]], what);
  };

  test("#290: the form in the result of the pressed call is opened without the consent, once", async () => {
    const asked: unknown[] = [];
    const x = await formApp({}, async (...a) => (asked.push(a), PAGE));
    await x.call();
    assert.equal(await x.open(), true);
    assert.deepEqual([asked, x.s.log.forms, x.s.log.linkAsks, x.s.log.opened], [[[SID, FORM]], [PAGE], [], []]);
    assert.equal(await x.open(), false);
    assert.deepEqual([asked.length, x.s.log.forms.length, x.s.log.linkAsks], [1, 1, [FORM]]);
    // the screen is read between the press and the call, and the next press is on its own
    x.clock.t += 300;
    await x.s.rq("resources/read", { uri: "ui://fixture/step" });
    await x.call();
    await x.s.rq("resources/read", { uri: "ui://fixture/step" });
    assert.equal(await x.open(), true);
  });

  test("#290: asked for as before: no press, an old press, or a press that was for something else", async () => {
    await refused("nothing was called", {}, async () => {});
    await refused("a call with no press", {}, (x) => x.call("step", false));
    await refused("a press said for another request", {}, async (x) => (x.s.host.userPressed(99_999, 1), x.call("step", false)));
    await refused("the link comes late", {}, async (x) => (await x.call(), (x.clock.t += 5001)));
    await refused("a later call with no press", {}, async (x) => (await x.call(), x.call("step", false)));
    await refused("a second call of one press", {}, async (x) => (await x.call(), (x.clock.t += 1000), x.call("step", 1)));
    await refused("a second call of one press, long after", {}, async (x) => (await x.call(), (x.clock.t += 60_000), x.call("step", 1)));
    await refused("a press before the last one used", {}, async (x) => (await x.call("step", 5), x.call("step", 4)));
    for (const press of [undefined, null, "2", NaN, Infinity, 1.5, 0, -1]) await refused(`no number of a press: ${String(press)}`, {}, (x) => (x.s.host.userPressed(x.s.nextId(), press), x.call("step", false)));
    await refused("a call of its own after the press went to a tool that is asked for", { viewOk: true }, async (x) => (await x.call("both"), (x.clock.t += 1000), x.call("step", 1)));
    // the call the word was for never came to the Host (not valid, for one), and the View uses its id again later
    await refused("an old word of a press", {}, async (x) => (x.s.host.userPressed(x.s.nextId(), 1), (x.clock.t += 1001), x.call("step", false)));
    await refused("a run of the Host after the call", {}, async (x) => (await x.call(), x.s.host.runTool("entry", {})));
    await refused("a tool the agent may call too", { viewOk: true }, (x) => x.call("both"));
    await refused("opened by hand", { settingsEntry: undefined, viewOk: true }, (x) => x.call());
    await refused("the desktop", { authForm: undefined, platform: "desktop" }, (x) => x.call());
  });

  test("#290: asked for as before: the call failed, was cancelled, or its result has another address", async () => {
    await refused("a status", { callTool: () => ({ status: "TIMEOUT", result: null }) }, (x) => x.call());
    await refused("isError", { callTool: () => formResult(FORM, { isError: true }) }, (x) => x.call());
    await refused("another address", { callTool: () => formResult("http://127.0.0.1:7391/credential/form/other") }, (x) => x.call());
    await refused("no address", { callTool: okCall }, (x) => x.call());
    await refused("the address is in the text only", { callTool: () => ({ status: "OK", result: { content: [{ type: "text", text: FORM }] } }) }, (x) => x.call());
    await refused("an ordinary link that was in the result is not a form", { authForm: { now: () => 0, page: async () => null }, callTool: () => formResult("https://docs.example/") }, (x) => x.call(), "https://docs.example/");
    let answer!: (v: unknown) => void;
    await refused("cancelled", { callTool: () => new Promise((r) => (answer = r)) }, async (x) => {
      const c = x.callId();
      await tick();
      await x.s.nt("notifications/cancelled", { requestId: c.id, reason: "user" });
      await tick();
      answer(formResult());
      await tick();
    });
  });

  test("#290: a slow answer, and two calls at once: only the newest call counts, within its time", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const slow = await formApp({ callTool: () => new Promise((r) => answers.push(r)) });
    const a = slow.callId();
    await tick();
    slow.clock.t += 30_001;
    answers[0]!(formResult());
    await a.done;
    assert.equal(await slow.open(), false);

    answers.length = 0;
    const two = await formApp({ callTool: () => new Promise((r) => answers.push(r)) });
    const first = two.callId();
    await tick();
    const second = two.callId("step", false);
    await tick();
    answers[1]!(formResult());
    answers[0]!(formResult());
    await Promise.all([first.done, second.done]);
    assert.equal(await two.open(), false);
    assert.deepEqual(two.s.log.forms, []);
  });

  test("#290: one link uses the press up, whatever it was", async () => {
    const x = await formApp();
    await x.call();
    assert.equal(await x.open("https://docs.example/"), false);
    assert.equal(await x.open(), false);
    assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], ["https://docs.example/", FORM]]);
  });

  test("#290: an address the center does not know, a failure, or an answer that is not a form of the relay: asked for as before", async () => {
    const bad = [null, "", FORM, "https://evil.example/credential/form/a", "//evil.example/api/mcp-auth/common/sb/credential/form/a", "/api/mcp-auth/common/sb/credential/callback", "/api/graphql", "/api/mcp-auth/common/../x/credential/form/a", `${PAGE}?a=1`, `${PAGE}#a`, `${PAGE}/`, "/api/mcp-auth/common/s%62/credential/form/a", "javascript:alert(1)"];
    for (const answer of [...bad, "throw"]) {
      const x = await formApp({}, async () => {
        if (answer === "throw") throw new Error("down");
        return answer as string | null;
      });
      await x.call();
      assert.equal(await x.open(), false, String(answer));
      assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], [FORM]], String(answer));
    }
  });

  test("#290: another act, or the end of the time, while the center is asked: the late answer opens nothing by itself", async () => {
    const late = async (what: string, act: (x: FormApp) => unknown, asks = [FORM]) => {
      let answer!: (v: string) => void;
      const x = await formApp({}, () => new Promise((r) => (answer = r)));
      await x.call();
      const link = x.s.rqId("ui/open-link", { url: FORM });
      await tick();
      await act({ ...x, link } as never);
      await tick();
      answer(PAGE);
      await link.done;
      assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], asks], what);
    };
    await late("another call", (x) => x.call("step", false));
    await late("another pressed call", (x) => ((x.clock.t += 4999), x.call()));
    await late("another link", (x) => x.open("https://docs.example/"), ["https://docs.example/", FORM]);
    await late("a link that is not valid", (x) => x.s.rq("ui/open-link", { url: "javascript:alert(1)" }));
    await late("a run of the Host", (x) => x.s.host.runTool("entry", {}));
    await late("the time is over", (x) => (x.clock.t += 5001));
  });

  test("#290: a link request cancelled while the center is asked goes nowhere and asks nothing", async () => {
    let answer!: (v: string) => void;
    const x = await formApp({}, () => new Promise((r) => (answer = r)));
    await x.call();
    const link = x.s.rqId("ui/open-link", { url: FORM });
    await tick();
    await x.s.nt("notifications/cancelled", { requestId: link.id, reason: "user" });
    await tick();
    answer(PAGE);
    await tick();
    assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], []]);
  });

  test("#290: a link that is not valid uses the press up too", async () => {
    const x = await formApp();
    await x.call();
    await x.s.rq("ui/open-link", { url: "javascript:alert(1)" });
    assert.equal(await x.open(), false);
    assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], [FORM]]);
  });

  test("#290: on the way to the form, the calls of the View are refused and not sent; a press of the user, and the end of the time, let them through", async () => {
    const left = async (over: Over = {}) => {
      const x = await formApp(over);
      await x.call();
      assert.equal(await x.open(), true);
      const sent = x.s.log.calls.length;
      return { ...x, more: () => x.s.log.calls.length - sent };
    };
    const failed = (r: any) => !!r.error || r.result?.isError === true;

    const poll = await left();
    for (const t of [0, 1000, 58_999]) {
      poll.clock.t += t;
      assert.equal(failed(await poll.call("step", false)), true);
      assert.equal(failed(await poll.call("step", 1)), true, "the press already used");
    }
    assert.deepEqual([poll.more(), poll.s.log.cancels, poll.s.log.statuses, poll.s.log.viewAsks], [0, [], [], []]);
    // reading a screen is no act to the center; a link is asked for as before and the center is not asked about it
    await poll.s.rq("resources/read", { uri: "ui://fixture/step" });
    assert.equal(poll.s.log.reads.length, 1);
    assert.equal(await poll.open("https://docs.example/"), false);
    assert.deepEqual([poll.s.log.linkAsks, poll.s.log.forms], [["https://docs.example/"], [PAGE]]);
    // still here after the time (the user stopped the page): the View works again
    poll.clock.t += 1;
    assert.equal(failed(await poll.call("step", false)), false);
    assert.equal(poll.more(), 1);

    const pressed = await left();
    assert.equal(failed(await pressed.call()), false);
    assert.equal(failed(await pressed.call("step", false)), false);
    assert.equal(pressed.more(), 2);

    const run = await left();
    await run.s.host.runTool("entry", {});
    assert.equal(failed(await run.call("step", false)), false);
    assert.equal(run.more(), 2);
  });

  test("#290: a call that waited for its consent while the screen left is not sent; where the form was only asked for, nothing is held", async () => {
    let yes!: (v: boolean) => void;
    const x = await formApp({ viewGate: new Promise((r) => (yes = r)) });
    const waits = x.callId("both", false);
    await tick();
    await x.call();
    assert.equal(await x.open(), true);
    yes(true);
    assert.ok((await waits.done).error ?? (await waits.done).result?.isError);
    assert.deepEqual(x.s.log.calls.map((c: any) => c.name ?? c[2]).filter((n: string) => n === "both"), []);

    const asked = await formApp({}, async () => null);
    await asked.call();
    assert.equal(await asked.open(), false);
    const before = asked.s.log.calls.length;
    await asked.call("step", false);
    assert.equal(asked.s.log.calls.length, before + 1);
  });

  test("#290: an App closed while the center is asked goes nowhere", async () => {
    let answer!: (v: string) => void;
    const x = await formApp({}, () => new Promise((r) => (answer = r)));
    await x.call();
    void x.s.rq("ui/open-link", { url: FORM });
    await tick();
    const closing = x.s.host.close();
    answer(PAGE);
    await closing;
    await tick();
    assert.deepEqual([x.s.log.forms, x.s.log.linkAsks], [[], []]);
  });

  const link = (uri: unknown) => ({ type: "resource_link", uri, name: "screen" });
  const linked = (uris: unknown[], more: object = {}) => ({ status: "OK", result: { content: uris.map(link), ...more } });

  test("#274: the screen the Host's own run of the entry point links to is bound: its app-only steps need no consent", async () => {
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: (n) => (n === "entry" ? linked(["ui://s/other?command=a"]) : okCall()), viewOk: false });
    await s.init();
    assert.ok((await s.rq("tools/call", { name: "other_screen", arguments: {} })).error);
    await s.host.runTool("entry", {});
    assert.ok((await s.rq("tools/call", { name: "other_screen", arguments: {} })).result);
    // A tool the agent may call too is asked for, linked or not.
    assert.ok((await s.rq("tools/call", { name: "both", arguments: {} })).error);
    assert.deepEqual(s.log.viewAsks, ["other_screen", "both"]);
  });

  test("#274: a link the View's own call got, a failed run, another tool's run, or a link that is not exactly the screen binds nothing", async () => {
    const ask = async (over: Over, run: (s: Awaited<ReturnType<typeof setup>>) => Promise<unknown>) => {
      const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", viewOk: false, ...over });
      await s.init();
      await run(s);
      const before = s.log.viewAsks.length;
      assert.ok((await s.rq("tools/call", { name: "other_screen", arguments: {} })).error);
      assert.equal(s.log.viewAsks.length, before + 1);
    };
    const good = "ui://s/other";
    await ask({ callTool: () => linked([good]) }, (s) => s.rq("tools/call", { name: "entry", arguments: {} }));
    await ask({ callTool: () => linked([good]) }, (s) => s.host.runTool("both", {}));
    await ask({ callTool: () => linked([good], { isError: true }) }, (s) => s.host.runTool("entry", {}));
    await ask({ callTool: () => ({ ...linked([good]), status: "STALE" }) }, (s) => s.host.runTool("entry", {}));
    await ask({ callTool: () => linked([good]), settingsEntry: undefined }, (s) => s.host.runTool("entry", {}));
    const bad = ["", null, 1, "ui://s/other#x", "ui://s/other?a=1#x", "ui://s/oth", "ui://s/other/", "ui://s/other/x", "ui://s/x/../other", "ui://u@s/other", "ui://S/other", "ui://s/%6fther", " ui://s/other", "https://s/other", "ui://t/other"];
    await ask({ callTool: () => linked(bad) }, (s) => s.host.runTool("entry", {}));
    await ask({ callTool: () => ({ status: "OK", result: { content: [{ type: "text", text: good }, null], structuredContent: { uri: good } } }) }, (s) => s.host.runTool("entry", {}));
  });

  test("#274: a screen URI without a path binds nothing, declared or linked", async () => {
    for (const uri of ["ui://s", "ui://s/", "ui://s?a=1", "ui://"]) {
      const tools = [uiTool("entry", uri, ["model", "app"]), uiTool("step", uri, ["app"])];
      const s = await setup({ tools, settingsEntry: "entry", callTool: () => linked([uri]), viewOk: false });
      await s.init();
      await s.host.runTool("entry", {});
      assert.ok((await s.rq("tools/call", { name: "step", arguments: {} })).error, uri);
      assert.deepEqual(s.log.viewAsks, ["step"], uri);
    }
  });

  test("#274: a run the user cancelled binds nothing when its OK comes late; the next run does", async () => {
    let release: (v: any) => void = () => {};
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: (n) => (n === "entry" ? new Promise((r) => (release = r)) : okCall()), viewOk: false });
    await s.init();
    const late = s.host.runTool("entry", {});
    await tick();
    await s.host.cancelRun();
    release(linked(["ui://s/other"]));
    assert.equal((await late).status, "OK");
    assert.ok((await s.rq("tools/call", { name: "other_screen", arguments: {} })).error);
    assert.deepEqual(s.log.viewAsks, ["other_screen"]);
    const next = s.host.runTool("entry", {});
    await tick();
    release(linked(["ui://s/other"]));
    await next;
    assert.ok((await s.rq("tools/call", { name: "other_screen", arguments: {} })).result);
    assert.equal(s.log.viewAsks.length, 1);
  });

  test("#274: an App not opened by the settings button asks for the same tools, whatever the View says of itself", async () => {
    const s = await setup({ tools: SETTINGS_TOOLS, callTool: okCall, viewOk: false });
    await s.init();
    for (const name of ["step", "entry"]) assert.ok((await s.rq("tools/call", { name, arguments: {}, origin: "USER", settingsEntry: "entry", _meta: { userGesture: true } })).error, name);
    assert.deepEqual(s.log.viewAsks, ["step", "entry"]);
    assert.equal(s.log.calls.length, 0);
  });

  test("#274: a step without the consent is still cancelled, refused by the Center when stale, and not run after the close", async () => {
    let release: (v: any) => void = () => {};
    const s = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: () => new Promise((r) => (release = r)) });
    await s.init();
    const c = s.rqId("tools/call", { name: "step", arguments: {} });
    await tick();
    await s.nt("notifications/cancelled", { requestId: c.id, reason: "user" });
    await tick();
    assert.deepEqual(s.log.cancels, [s.log.calls[0].callId]);
    release(contract.call.cancelled.response);

    const t = await setup({ tools: SETTINGS_TOOLS, settingsEntry: "entry", callTool: () => contract.call.stale.response });
    await t.init();
    assert.ok((await t.rq("tools/call", { name: "step", arguments: {} })).error);
    assert.deepEqual(t.log.statuses, ["STALE"]);
    await t.host.close();
    // The closed Host takes nothing more from the View.
    await assert.rejects(t.nt("tools/call", { name: "step", arguments: {} }));
    assert.equal(t.log.calls.length, 1);
  });

  test("consent refused: no call, and it is asked again the next time", async () => {
    const s = await setup({ viewOk: false });
    await s.init();
    const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.ok(a.error);
    await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.deepEqual(s.log.viewAsks, ["increment", "increment"]);
    assert.equal(s.log.calls.length, 0);
  });

  test("a tool the View may not call is refused before the consent", async () => {
    const s = await setup();
    await s.init();
    for (const name of ["model_only", "denied_ui"]) assert.ok((await s.rq("tools/call", { name, arguments: {} })).error, name);
    assert.equal(s.log.viewAsks.length, 0);
    assert.equal(s.log.calls.length, 0);
  });

  test("the Center's refusal reaches the View as an error without the Center's detail", async () => {
    const s = await setup({ callTool: () => contract.call.closed.response });
    await s.init();
    const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.ok(a.error);
    assert.deepEqual(s.log.statuses, ["CLOSED"]);
    const u = await s.rq("tools/call", { name: "no_such_tool", arguments: {} });
    assert.ok(u.error);
  });

  test("a tool error (isError) is a result, not a protocol error", async () => {
    const s = await setup({ callTool: () => contract.call.toolError.response });
    await s.init();
    const a = await s.rq("tools/call", { name: "increment", arguments: { by: "x" } });
    assert.equal(a.result.isError, true);
  });

  test("the View cancels its call: the Center is told", async () => {
    let release: (v: any) => void = () => {};
    const s = await setup({ callTool: () => new Promise((r) => (release = r)) });
    await s.init();
    const c = s.rqId("tools/call", { name: "increment", arguments: { by: 1 } });
    await tick();
    assert.equal(s.log.calls.length, 1);
    await s.nt("notifications/cancelled", { requestId: c.id, reason: "user" });
    await tick();
    assert.deepEqual(s.log.cancels, [s.log.calls[0].callId]);
    release(contract.call.cancelled.response);
    await tick();
  });

  test("#268: the View's call ends while its consent is open: the consent is withdrawn, and a yes that comes later calls nothing", async () => {
    let yes: (v: boolean) => void = () => {};
    const s = await setup({ viewGate: new Promise<boolean>((r) => (yes = r)) });
    await s.init();
    const c = s.rqId("tools/call", { name: "increment", arguments: { by: 1 } });
    await tick();
    assert.deepEqual(s.log.viewAsks, ["increment"]);
    assert.equal(s.signals.view[0]?.aborted, false);
    // What the View's SDK sends when its request times out.
    await s.nt("notifications/cancelled", { requestId: c.id, reason: "timeout" });
    await tick();
    assert.equal(s.signals.view[0]?.aborted, true);
    yes(true);
    await tick();
    assert.equal(s.log.calls.length, 0);
    assert.equal(s.log.cancels.length, 0);
    // The withdrawn consent consented to nothing: the next call of the same tool is asked again.
    const again = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.ok(again.result, JSON.stringify(again));
    assert.deepEqual(s.log.viewAsks, ["increment", "increment"]);
    assert.equal(s.log.calls.length, 1);
  });

  test("#268: two calls wait for one consent and one of them ends: the consent stays for the other", async () => {
    let yes: (v: boolean) => void = () => {};
    const s = await setup({ viewGate: new Promise<boolean>((r) => (yes = r)) });
    await s.init();
    const a = s.rqId("tools/call", { name: "increment", arguments: { by: 1 } });
    const b = s.rqId("tools/call", { name: "increment", arguments: { by: 1 } });
    await tick();
    assert.deepEqual(s.log.viewAsks, ["increment"]);
    await s.nt("notifications/cancelled", { requestId: a.id, reason: "timeout" });
    await tick();
    assert.equal(s.signals.view[0]?.aborted, false);
    yes(true);
    assert.ok((await b.done).result);
    assert.equal(s.log.calls.length, 1);
    assert.deepEqual(s.log.viewAsks, ["increment"]);
  });

  test("#268: the View's call ends right after the yes: nothing is called, and the yes is not kept for the next call", async () => {
    // The end of the request is moved microtask by microtask across the moment the yes arrives.
    let uncalled = 0;
    for (let k = 0; k < 16; k++) {
      let yes: (v: boolean) => void = () => {};
      const s = await setup({ viewGate: new Promise<boolean>((r) => (yes = r)) });
      await s.init();
      const c = s.rqId("tools/call", { name: "increment", arguments: { by: 1 } });
      await tick();
      yes(true);
      for (let i = 0; i < k; i++) await Promise.resolve();
      await s.nt("notifications/cancelled", { requestId: c.id, reason: "timeout" });
      await tick();
      // The call had already left: the cancel of a running call is another test.
      if (s.log.calls.length) continue;
      uncalled++;
      const again = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
      assert.ok(again.result, `k=${k} ${JSON.stringify(again)}`);
      assert.deepEqual(s.log.viewAsks, ["increment", "increment"], `k=${k}`);
      assert.equal(s.log.calls.length, 1, `k=${k}`);
    }
    assert.ok(uncalled > 0);
  });

  test("#268: ui/open-link ends while its consent is open: withdrawn, and a yes that comes later opens nothing", async () => {
    let yes: (v: boolean) => void = () => {};
    const s = await setup({ linkGate: new Promise<boolean>((r) => (yes = r)) });
    await s.init();
    const c = s.rqId("ui/open-link", { url: "https://example.com/" });
    await tick();
    assert.equal(s.signals.link[0]?.aborted, false);
    await s.nt("notifications/cancelled", { requestId: c.id, reason: "timeout" });
    await tick();
    assert.equal(s.signals.link[0]?.aborted, true);
    yes(true);
    await tick();
    assert.equal(s.log.opened.length, 0);
  });

  test("#268: auth-webview/open ends while its consent is open: withdrawn, and a yes that comes later opens no window", async () => {
    let yes: (v: boolean) => void = () => {};
    const s = await setup({ authView: "ok", linkGate: new Promise<boolean>((r) => (yes = r)) });
    await s.init();
    const c = s.rqId("auth-webview/open", { id: "a1", url: "https://example.com/" });
    await tick();
    assert.equal(s.signals.link[0]?.aborted, false);
    await s.nt("notifications/cancelled", { requestId: c.id, reason: "timeout" });
    await tick();
    assert.equal(s.signals.link[0]?.aborted, true);
    yes(true);
    await tick();
    assert.equal(s.log.authOpened.length, 0);
    assert.equal(s.log.opened.length, 0);
  });

  test("resources/read goes to the Center", async () => {
    const s = await setup();
    await s.init();
    const r = await s.rq("resources/read", { uri: "ui://fixture-apps/counter.html" });
    assert.ok(r.result, JSON.stringify(r));
    assert.deepEqual(s.log.reads, ["ui://fixture-apps/counter.html"]);
  });

  test("ui/open-link: http(s) only, asked every time", async () => {
    const s = await setup();
    await s.init();
    assert.ok(!(await s.rq("ui/open-link", { url: "https://example.com/" })).result.isError);
    assert.ok(!(await s.rq("ui/open-link", { url: "https://example.com/" })).result.isError);
    assert.deepEqual(s.log.linkAsks, ["https://example.com/", "https://example.com/"]);
    assert.deepEqual(s.log.opened, ["https://example.com/", "https://example.com/"]);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "tauri://localhost/"]) {
      const r = await s.rq("ui/open-link", { url });
      assert.ok(r.error || r.result.isError, url);
    }
    assert.equal(s.log.linkAsks.length, 2);
    assert.equal(s.log.opened.length, 2);

    const d = await setup({ linkOk: false });
    await d.init();
    assert.equal((await d.rq("ui/open-link", { url: "https://example.com/" })).result.isError, true);
    assert.equal(d.log.opened.length, 0);
  });

  test("what the settings screen does not have is an error; the display mode stays inline; the height is limited", async () => {
    const s = await setup();
    await s.init();
    assert.ok((await s.rq("ui/message", { role: "user", content: [{ type: "text", text: "x" }] })).error);
    assert.ok((await s.rq("ui/update-model-context", { content: [{ type: "text", text: "x" }] })).error);
    assert.ok((await s.rq("ui/download-file", { contents: [] })).error);
    assert.ok((await s.rq("sampling/createMessage", { messages: [], maxTokens: 1 })).error);
    assert.ok((await s.rq("no/such-method", {})).error);
    assert.deepEqual((await s.rq("ui/request-display-mode", { mode: "fullscreen" })).result, { mode: "inline" });
    await s.nt("ui/notifications/size-changed", { width: 5000, height: 99999 });
    await s.nt("ui/notifications/size-changed", { width: 10, height: 240 });
    await s.nt("notifications/message", { level: "info", data: "hello" });
    await tick();
    assert.deepEqual(s.log.heights, [MCP_APP_MAX_HEIGHT, 240]);
    assert.deepEqual(s.log.logs, [{ level: "info", data: "hello" }]);
    assert.equal(s.log.calls.length, 0);
  });

  test("the user's run: tool-input, the Center (origin USER), tool-result", async () => {
    const s = await setup();
    await assert.rejects(s.host.runTool("show_counter", { label: "a" }));
    assert.equal(s.log.calls.length, 0);
    await s.init();
    const r = await s.host.runTool("show_counter", { label: "a" });
    await tick();
    assert.equal(r.status, "OK");
    assert.deepEqual(s.log.calls.map((c) => [c.name, c.origin, c.args]), [["show_counter", "USER", { label: "a" }]]);
    assert.equal(s.log.viewAsks.length, 0);
    const m = s.notes.map((x) => x.method).filter((x) => x.startsWith("ui/notifications/tool-"));
    assert.deepEqual(m, ["ui/notifications/tool-input", "ui/notifications/tool-result"]);
    assert.deepEqual(s.notes.find((x) => x.method === "ui/notifications/tool-input").params.arguments, { label: "a" });
    assert.deepEqual(s.notes.find((x) => x.method === "ui/notifications/tool-result").params.structuredContent, { count: 0 });
  });

  test("the user's run, cancelled: mcpAppCancel with its callId, then tool-cancelled", async () => {
    let release: (v: any) => void = () => {};
    const s = await setup({ callTool: () => new Promise((r) => (release = r)) });
    await s.init();
    const p = s.host.runTool("show_counter", {});
    await tick();
    await assert.rejects(s.host.runTool("show_counter", {}));
    await s.host.cancelRun();
    assert.deepEqual(s.log.cancels, [s.log.calls[0].callId]);
    release(contract.call.cancelled.response);
    assert.equal((await p).status, "CANCELLED");
    await tick();
    const m = s.notes.map((x) => x.method).filter((x) => x.startsWith("ui/notifications/tool-"));
    assert.deepEqual(m, ["ui/notifications/tool-input", "ui/notifications/tool-cancelled"]);
    assert.deepEqual(s.log.statuses, ["CANCELLED"]);
  });

  test("close: ui/resource-teardown, then the view is dropped, then mcpAppClose, once", async () => {
    const s = await setup();
    await s.init();
    await s.host.close();
    await s.host.close();
    assert.deepEqual(s.requests.map((m) => m.method), ["ui/resource-teardown"]);
    assert.deepEqual(s.log.order, ["ui/resource-teardown", "dropView", "mcpAppClose"]);
    assert.deepEqual(s.log.closes, [SID]);
    assert.equal(s.host.closed, true);
    await assert.rejects(s.host.runTool("show_counter", {}));
    assert.equal(s.log.calls.length, 0);
  });

  test("close: mcpAppClose is still called when dropping the view fails", async () => {
    const s = await setup({
      dropView: async () => {
        throw new Error("drop failed");
      },
    });
    await s.init();
    await s.host.close();
    assert.deepEqual(s.log.order, ["ui/resource-teardown", "dropView", "mcpAppClose"]);
    assert.deepEqual(s.log.closes, [SID]);
    assert.equal(s.host.closed, true);
  });
});

// #183: the auth view has methods of its own (`auth-webview/open`, `auth-webview/close`). `ui/open-link` always goes to the
// default browser, and the auth methods never do.
describe("MCP Apps host: the auth view (auth-webview/open, auth-webview/close)", () => {
  const URL_OK = "https://auth.example.com/authorize?state=abc";
  type S = Awaited<ReturnType<typeof setup>>;
  const open = (s: S, id: unknown, url: unknown) => s.rq("auth-webview/open", { id, url });
  const close = (s: S, id: unknown) => s.rq("auth-webview/close", { id });

  test("the capability tells whether the shell has an auth view", async () => {
    const a = await setup({ authView: "ok" });
    assert.deepEqual((await a.init()).result.hostCapabilities.experimental, { "auth-webview": { available: true } });
    const b = await setup();
    assert.deepEqual((await b.init()).result.hostCapabilities.experimental, { "auth-webview": { available: false } });
  });

  test("#286: the Web says nothing of an auth view, so a View may use the standard link; the auth methods stay an error", async () => {
    const s = await setup({ platform: "web" });
    const caps = (await s.init()).result.hostCapabilities;
    assert.equal("auth-webview" in (caps.experimental ?? {}), false);
    assert.deepEqual(caps.openLinks, {});
    assert.ok((await open(s, "a1", URL_OK)).error);
  });

  test("with an auth view: asked with the target auth, opened in the auth view only", async () => {
    const s = await setup({ authView: "ok" });
    await s.init();
    assert.deepEqual((await open(s, "a1", URL_OK)).result, {});
    assert.deepEqual((await open(s, "a2", URL_OK)).result, {});
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"], [URL_OK, "auth"]]);
    assert.deepEqual(s.log.authOpened, [["a1", URL_OK], ["a2", URL_OK]]);
    assert.equal(s.log.opened.length, 0);
  });

  test("without an auth view: an error before any consent, and the default browser is not used", async () => {
    const s = await setup();
    await s.init();
    const m = await open(s, "a1", URL_OK);
    assert.ok(m.error !== undefined);
    assert.ok(!JSON.stringify(m).includes("auth.example.com"));
    assert.equal(s.log.linkArgs.length, 0);
    assert.equal(s.log.opened.length, 0);
    assert.equal(s.log.authOpened.length, 0);
  });

  test("consent refused: an error, nothing is opened anywhere", async () => {
    const s = await setup({ authView: "ok", linkOk: false });
    await s.init();
    assert.ok((await open(s, "a1", URL_OK)).error !== undefined);
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.equal(s.log.authOpened.length, 0);
    assert.equal(s.log.opened.length, 0);
  });

  test("the auth view fails: an error, with no fallback to the default browser", async () => {
    const s = await setup({ authView: "throw" });
    await s.init();
    const m = await open(s, "a1", URL_OK);
    assert.ok(m.error !== undefined);
    assert.ok(!JSON.stringify(m).includes("no window"));
    assert.deepEqual(s.log.authOpened, [["a1", URL_OK]]);
    assert.equal(s.log.opened.length, 0);
  });

  test("ui/open-link keeps the default browser even where an auth view exists", async () => {
    const s = await setup({ authView: "ok" });
    await s.init();
    assert.ok(!(await s.rq("ui/open-link", { url: URL_OK })).result.isError);
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "browser"]]);
    assert.deepEqual(s.log.opened, [URL_OK]);
    assert.equal(s.log.authOpened.length, 0);
  });

  test("a URL or an id that is refused: an error, no consent, nothing opened", async () => {
    const s = await setup({ authView: "ok" });
    await s.init();
    const long = "https://example.com/" + "a".repeat(2029);
    assert.equal(long.length, 2049);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pass@example.com/", "mcpappsandbox://localhost/", long, "", 1, null]) {
      assert.ok((await open(s, "a1", url)).error !== undefined, String(url).slice(0, 40));
    }
    for (const id of ["", "x".repeat(300), 1, null]) {
      assert.ok((await open(s, id, URL_OK)).error !== undefined, String(id).slice(0, 40));
      assert.ok((await close(s, id)).error !== undefined, String(id).slice(0, 40));
    }
    assert.equal(s.log.linkArgs.length, 0);
    assert.equal(s.log.authOpened.length, 0);
    assert.equal(s.log.authClosed.length, 0);
    assert.equal(s.log.opened.length, 0);
  });

  test("close: only the id of the latest open closes; an old, unknown or repeated id is answered and nothing is done", async () => {
    const s = await setup({ authView: "ok" });
    await s.init();
    assert.deepEqual((await close(s, "never-opened")).result, {});
    await open(s, "a1", URL_OK);
    await open(s, "a2", URL_OK);
    assert.deepEqual((await close(s, "a1")).result, {});
    assert.equal(s.log.authClosed.length, 0);
    assert.deepEqual((await close(s, "a2")).result, {});
    assert.deepEqual(s.log.authClosed, [["a2"]]);
    assert.deepEqual((await close(s, "a2")).result, {});
    assert.deepEqual(s.log.authClosed, [["a2"]]);
  });

  test("a close while the consent is open: the open is an error and no window is made", async () => {
    let answer!: (ok: boolean) => void;
    const s = await setup({ authView: "ok", linkGate: new Promise<boolean>((r) => (answer = r)) });
    await s.init();
    const opening = open(s, "a1", URL_OK);
    await tick();
    assert.deepEqual(s.log.linkArgs, [[URL_OK, "auth"]]);
    assert.deepEqual((await close(s, "a1")).result, {});
    answer(true);
    assert.ok((await opening).error !== undefined);
    assert.equal(s.log.authOpened.length, 0);
    assert.equal(s.log.opened.length, 0);
  });

  test("only the id, the URL and the target leave the Host; the answer carries nothing", async () => {
    const s = await setup({ authView: "ok" });
    await s.init();
    assert.deepEqual((await open(s, "a1", URL_OK)).result, {});
    assert.deepEqual((await close(s, "a1")).result, {});
    const out = JSON.stringify([s.log.linkArgs, s.log.authOpened, s.log.authClosed]);
    assert.equal(out, JSON.stringify([[[URL_OK, "auth"]], [["a1", URL_OK]], [["a1"]]]));
    assert.ok(!out.includes(SID));
    // No tool, read or close of the App was caused by the auth view.
    assert.equal(s.log.calls.length, 0);
    assert.equal(s.log.reads.length, 0);
    assert.equal(s.log.closes.length, 0);
  });
});

/** Runs fn with `globalThis.crypto` replaced, and puts the real one back. */
async function withCrypto(value: object, fn: () => Promise<void>): Promise<void> {
  const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
  try {
    await fn();
  } finally {
    if (real) Object.defineProperty(globalThis, "crypto", real);
    else delete (globalThis as { crypto?: unknown }).crypto;
  }
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// #183: a Web shell over plain HTTP is not a secure context, and crypto.randomUUID is missing there.
describe("MCP Apps host: the call id", () => {
  test("without crypto.randomUUID a tools/call of the View still runs, each call with a v4 UUID of its own", async () => {
    const real = globalThis.crypto;
    await withCrypto({ getRandomValues: (a: Uint8Array) => real.getRandomValues(a) }, async () => {
      const s = await setup({ realCallId: true });
      await s.init();
      const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
      assert.deepEqual(a.result?.structuredContent, { count: 1 }, JSON.stringify(a));
      const b = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
      assert.ok(b.result, JSON.stringify(b));
      assert.deepEqual(s.log.calls.map((c) => [c.sid, c.name, c.origin]), [[SID, "increment", "VIEW"], [SID, "increment", "VIEW"]]);
      const ids = s.log.calls.map((c) => c.callId as string);
      for (const id of ids) assert.match(id, UUID_V4);
      assert.notEqual(ids[0], ids[1]);
    });
  });

  test("with crypto.randomUUID the call id is the one it gives", async () => {
    const real = globalThis.crypto;
    const given: string[] = [];
    const randomUUID = () => {
      const v = real.randomUUID();
      given.push(v);
      return v;
    };
    await withCrypto({ randomUUID, getRandomValues: (a: Uint8Array) => real.getRandomValues(a) }, async () => {
      const s = await setup({ realCallId: true });
      await s.init();
      const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
      assert.deepEqual(a.result?.structuredContent, { count: 1 }, JSON.stringify(a));
      const ids = s.log.calls.map((c) => c.callId as string);
      assert.equal(ids.length, 1);
      assert.deepEqual(ids, given);
      assert.match(ids[0]!, UUID_V4);
    });
  });
});

// #269: the theme of the screen in the standard host context (`theme`, `styles.variables`) and its change.
describe("MCP Apps host: the theme", () => {
  const VARS = { "--color-background-primary": "#020617", "--color-text-primary": "#f1f5f9" } as const;
  const DARK: McpAppHostTheme = { theme: "dark", variables: { ...VARS } };
  const changed = (s: { notes: any[] }) => s.notes.filter((m) => m.method === "ui/notifications/host-context-changed");

  test("the answer of ui/initialize carries the theme and the variables, and nothing else is added", async () => {
    const s = await setup({ theme: DARK });
    const res = (await s.init()).result;
    assert.deepEqual(Object.keys(res.hostContext).sort(), ["availableDisplayModes", "displayMode", "platform", "styles", "theme"]);
    assert.equal(res.hostContext.theme, "dark");
    assert.deepEqual(res.hostContext.styles, { variables: VARS });
    assert.equal(changed(s).length, 0);
  });

  test("without a theme the host context has no theme key", async () => {
    const s = await setup();
    const res = (await s.init()).result;
    assert.equal("theme" in res.hostContext, false);
    assert.equal("styles" in res.hostContext, false);
  });

  test("a change is told once with only the keys that changed; the same theme again tells nothing", async () => {
    const s = await setup({ theme: DARK });
    await s.init();
    s.host.setTheme({ theme: "light", variables: { ...VARS } });
    await tick();
    assert.deepEqual(changed(s).map((m) => m.params), [{ theme: "light" }]);
    s.host.setTheme({ theme: "light", variables: { ...VARS } });
    await tick();
    assert.equal(changed(s).length, 1);
    s.host.setTheme({ theme: "light", variables: { ...VARS, "--color-text-primary": "#000000" } });
    await tick();
    assert.equal(changed(s).length, 2);
    assert.deepEqual(changed(s)[1].params, { styles: { variables: { ...VARS, "--color-text-primary": "#000000" } } });
  });

  test("a theme set before connect is the one ui/initialize answers", async () => {
    const s = await setup({ theme: DARK, beforeConnect: (h) => h.setTheme({ theme: "light", variables: { ...VARS } }) });
    const res = (await s.init()).result;
    assert.equal(res.hostContext.theme, "light");
  });

  test("after close a change tells nothing", async () => {
    const s = await setup({ theme: DARK });
    await s.init();
    await s.host.close();
    s.host.setTheme({ theme: "light", variables: {} });
    await tick();
    assert.equal(changed(s).length, 0);
  });

  test("a View that does not read the theme works as before", async () => {
    const s = await setup({ theme: DARK });
    await s.init();
    const a = await s.rq("tools/call", { name: "increment", arguments: { by: 1 } });
    assert.deepEqual(a.result.structuredContent, { count: 1 });
    s.host.setTheme({ theme: "light", variables: {} });
    await tick();
    const r = await s.host.runTool("show_counter", {});
    assert.equal(r.status, "OK");
  });
});
