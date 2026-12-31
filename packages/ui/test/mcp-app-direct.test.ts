// The direct entry point of a connection (#261, E3 / E5 / E6 / E7): the lists read per connection, and the declared tool run once
// after the initialization, on the real Host (api/mcp-app-host.ts) driven as a View would over an in-memory transport.
// The Center's answers are the contract fixture. No Panel, no Center.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createMcpAppHost, type McpAppHost, type McpAppHostDeps } from "../api/mcp-app-host";
import { createMcpAppLists, mcpAppDirectStillDeclared, mcpAppOnce, type McpAppListState } from "../api/mcp-app-direct";
import { mcpAppDirectEntry, type McpAppTool, type McpAppToolsResult } from "../api/mcp-app-util";

const contract = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "center", "test", "fixtures", "mcp-apps", "contract.json"), "utf8"));
const unwrap = (v: any) => v?.response ?? v;
const TOOLS_OK = unwrap(contract.tools.ok) as McpAppToolsResult;
const TOOLS_PLAIN = unwrap(contract.tools.plainServer) as McpAppToolsResult;
const OPEN = unwrap(contract.open.ok);
const SID = "app-0001";
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe("direct entry point: the lists of the connections (E3)", () => {
  test("every connection is read once, each answer stays under its own name with its configHash, and no tool is called", async () => {
    const lists = new Map<string, McpAppListState>();
    const asked: string[] = [];
    const l = createMcpAppLists(lists, async (name) => {
      asked.push(name);
      return name === "with-entry" ? { ...TOOLS_OK, configHash: "hash-entry" } : { ...TOOLS_PLAIN, configHash: "hash-plain" };
    });
    await l.loadAll(["with-entry", "plain"]);
    assert.deepEqual(asked, ["with-entry", "plain"]);
    assert.equal(lists.get("with-entry")?.result?.configHash, "hash-entry");
    assert.equal(lists.get("plain")?.result?.configHash, "hash-plain");
    assert.equal(mcpAppDirectEntry(lists.get("with-entry")?.result?.tools ?? [])?.name, "show_counter");
    assert.equal(mcpAppDirectEntry(lists.get("plain")?.result?.tools ?? []), null);
  });

  test("the newest read wins: an earlier answer that arrives later does not replace it", async () => {
    const lists = new Map<string, McpAppListState>();
    const gates: ((r: McpAppToolsResult) => void)[] = [];
    const l = createMcpAppLists(lists, () => new Promise<McpAppToolsResult>((res) => gates.push(res)));
    const first = l.loadAll(["a"]);
    const second = l.loadAll(["a"]);
    assert.equal(gates.length, 2);
    gates[1]?.({ ...TOOLS_PLAIN, configHash: "new" });
    await second;
    gates[0]?.({ ...TOOLS_OK, configHash: "old" });
    await first;
    assert.equal(lists.get("a")?.result?.configHash, "new");
    assert.equal(mcpAppDirectEntry(lists.get("a")?.result?.tools ?? []), null);
  });

  test("a connection that is no longer named is forgotten, also when its answer arrives later; a failed read stays with its own name", async () => {
    const lists = new Map<string, McpAppListState>();
    let late: (r: McpAppToolsResult) => void = () => {};
    const l = createMcpAppLists(lists, (name) => {
      if (name === "gone") return new Promise<McpAppToolsResult>((res) => (late = res));
      if (name === "bad") return Promise.reject(new Error("read failed"));
      return Promise.resolve({ ...TOOLS_OK, configHash: "h" });
    });
    const first = l.loadAll(["gone", "bad", "good"]);
    await tick();
    await l.loadAll(["bad", "good"]);
    late({ ...TOOLS_OK, configHash: "late" });
    await first;
    assert.deepEqual([...lists.keys()].sort(), ["bad", "good"]);
    assert.equal(lists.get("bad")?.error, "read failed");
    assert.equal(lists.get("bad")?.result, undefined);
    assert.equal(lists.get("good")?.result?.configHash, "h");
  });

  test("the list button while a read is in progress asks nothing more", async () => {
    const lists = new Map<string, McpAppListState>();
    let n = 0;
    let release: (r: McpAppToolsResult) => void = () => {};
    const l = createMcpAppLists(lists, () => {
      n++;
      return new Promise<McpAppToolsResult>((res) => (release = res));
    });
    const p = l.load("a");
    await l.load("a");
    assert.equal(n, 1);
    assert.equal(lists.get("a")?.loading, true);
    release(TOOLS_OK);
    await p;
    assert.equal(lists.get("a")?.loading, false);
  });
});

describe("direct entry point: a connection of any saved name (E3)", () => {
  test("names an object inherits (__proto__, constructor, toString) are read, replaced by the newest read and forgotten as any other name", async () => {
    const lists = new Map<string, McpAppListState>();
    const special = ["__proto__", "constructor", "toString", "hasOwnProperty"];
    const l = createMcpAppLists(lists, async (name) => ({ ...TOOLS_OK, configHash: `hash-${name}` }));
    // nothing is there before a read: an inherited key is not taken for a list
    for (const n of special) assert.equal(lists.get(n), undefined);
    await l.loadAll(special);
    assert.deepEqual([...lists.keys()], special);
    for (const n of special) {
      assert.equal(lists.get(n)?.loading, false);
      assert.equal(lists.get(n)?.result?.configHash, `hash-${n}`);
      assert.equal(mcpAppDirectEntry(lists.get(n)?.result?.tools ?? [])?.name, "show_counter");
    }
    await l.loadAll(["constructor"]);
    assert.deepEqual([...lists.keys()], ["constructor"]);

    // the newest read of a special name wins, and a forgotten one drops its late answer
    const gated = new Map<string, McpAppListState>();
    const gates: ((r: McpAppToolsResult) => void)[] = [];
    const g = createMcpAppLists(gated, () => new Promise<McpAppToolsResult>((res) => gates.push(res)));
    const first = g.loadAll(["__proto__"]);
    const second = g.loadAll(["__proto__"]);
    gates[1]?.({ ...TOOLS_PLAIN, configHash: "new" });
    await second;
    gates[0]?.({ ...TOOLS_OK, configHash: "old" });
    await first;
    assert.equal(gated.get("__proto__")?.result?.configHash, "new");
    const third = g.loadAll(["__proto__"]);
    await g.loadAll([]);
    gates[2]?.({ ...TOOLS_OK, configHash: "late" });
    await third;
    assert.equal(gated.size, 0);
  });
});

describe("direct entry point: the declaration is checked against the answer of the open (E6)", () => {
  test("an open answer that no longer matches the list the button was drawn from is not run by itself", () => {
    const tool = mcpAppDirectEntry(TOOLS_OK.tools);
    assert.ok(tool);
    const open = { configHash: OPEN.configHash as string, tool: OPEN.tool as McpAppTool };
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, open), true);
    // the settings of the connection changed since the list was read
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, configHash: "cfg-other" }), false);
    // the declaration is gone, the tool is no longer allowed, its UI is another resource, or it is another tool
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, tool: { ...open.tool, globalEntrypoint: false } }), false);
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, tool: { ...open.tool, allowed: false } }), false);
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, tool: { ...open.tool, uiResourceUri: "ui://fixture-apps/other.html" } }), false);
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, tool: { ...open.tool, name: "other" } }), false);
    assert.equal(mcpAppDirectStillDeclared(TOOLS_OK, tool, { ...open, tool: null }), false);
    // no list to check against
    assert.equal(mcpAppDirectStillDeclared(null, tool, open), false);
    assert.equal(mcpAppDirectStillDeclared(undefined, tool, open), false);
    assert.equal(mcpAppDirectStillDeclared({ ...TOOLS_OK, status: "UNREACHABLE" }, tool, open), false);
  });
});

interface Answer { status: string; result: unknown }

/** The Host as the Panel makes it for a direct open: after the initialization the declared tool is run once with no arguments. */
async function setup(answer: () => Answer | Promise<Answer> = () => contract.call.userShowCounter.response) {
  const log = { calls: [] as any[], closes: [] as string[], statuses: [] as string[], inits: 0, runs: [] as Promise<unknown>[] };
  const notes: any[] = [];
  const once = mcpAppOnce();
  let host: McpAppHost | null = null;
  let n = 0;
  const deps = {
    callTool: async (sid: string, callId: string, name: string, args: unknown, origin: string) => {
      log.calls.push({ sid, callId, name, args, origin });
      return answer();
    },
    readResource: async () => unwrap(contract.read.ok),
    cancel: async () => {},
    close: async (sid: string) => void log.closes.push(sid),
    dropView: () => {},
    confirmViewTool: async () => true,
    confirmOpenLink: async () => true,
    openExternal: async () => {},
    onHeight: () => {},
    onStatus: (s: string) => void log.statuses.push(s),
    onLog: () => {},
    onInitialized: () => {
      log.inits++;
      once(() => {
        const h = host;
        if (h) log.runs.push(Promise.resolve(h.runTool("show_counter", {})).catch(() => null));
      });
    },
    newCallId: () => `call-${++n}`,
  } as unknown as McpAppHostDeps;
  const h = createMcpAppHost({ appSessionId: SID, resource: OPEN.resource, tools: TOOLS_OK.tools, platform: "desktop" }, deps);
  host = h;
  const [hostT, viewT] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (m: any) => void>();
  viewT.onmessage = (m: any) => {
    if (m.method === undefined) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.id !== undefined) void viewT.send({ jsonrpc: "2.0", id: m.id, result: {} });
    else notes.push(m);
  };
  await viewT.start();
  await h.connect(hostT);
  let id = 1;
  const rq = (method: string, params: unknown) => {
    const my = id++;
    const done = new Promise<any>((res) => waiting.set(my, res));
    void viewT.send({ jsonrpc: "2.0", id: my, method, params } as any);
    return done;
  };
  const initialized = async () => {
    await viewT.send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} } as any);
    await tick();
  };
  const init = async () => {
    await rq("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "fixture-counter", version: "0.0.1" }, appCapabilities: {} });
    await initialized();
  };
  const toolNotes = () => notes.map((x) => x.method).filter((x: string) => x.startsWith("ui/notifications/tool-"));
  return { host: h, log, notes, init, initialized, toolNotes };
}

describe("direct entry point: the declared tool after the initialization (E5 / E6 / E7)", () => {
  test("before the initialization no tool is called; a View that never initializes runs nothing (E5)", async () => {
    const s = await setup();
    await tick();
    assert.equal(s.log.inits, 0);
    assert.equal(s.log.calls.length, 0);
    await s.host.close();
    assert.equal(s.log.calls.length, 0);
    assert.deepEqual(s.log.closes, [SID]);
  });

  test("after the initialization the tool is called once (origin USER, no arguments) and its result reaches the View (E6)", async () => {
    const s = await setup();
    await s.init();
    await Promise.all(s.log.runs);
    await tick();
    assert.deepEqual(s.log.calls.map((c) => [c.sid, c.name, c.origin, c.args]), [[SID, "show_counter", "USER", {}]]);
    assert.deepEqual(s.toolNotes(), ["ui/notifications/tool-input", "ui/notifications/tool-result"]);
    assert.deepEqual(s.notes.find((x) => x.method === "ui/notifications/tool-input").params.arguments, {});
    assert.deepEqual(s.notes.find((x) => x.method === "ui/notifications/tool-result").params.structuredContent, { count: 0 });
  });

  test("a View that says initialized again does not run the tool again (E6)", async () => {
    const s = await setup();
    await s.init();
    await s.initialized();
    await s.initialized();
    await Promise.all(s.log.runs);
    assert.equal(s.log.inits, 3);
    assert.equal(s.log.calls.length, 1);
    assert.deepEqual(s.toolNotes(), ["ui/notifications/tool-input", "ui/notifications/tool-result"]);
  });

  test("a run that fails is told as a status and as tool-cancelled, with no second try (E7)", async () => {
    const s = await setup(() => ({ status: "TIMEOUT", result: null }));
    await s.init();
    await Promise.all(s.log.runs);
    await tick();
    assert.equal(s.log.calls.length, 1);
    assert.deepEqual(s.log.statuses, ["TIMEOUT"]);
    assert.deepEqual(s.toolNotes(), ["ui/notifications/tool-input", "ui/notifications/tool-cancelled"]);
  });

  test("closed while the run waits: the session is closed once and the late result does not reach the View (E7)", async () => {
    let release: (a: Answer) => void = () => {};
    const s = await setup(() => new Promise<Answer>((res) => (release = res)));
    await s.init();
    assert.equal(s.log.calls.length, 1);
    await s.host.close();
    release(contract.call.userShowCounter.response);
    await Promise.all(s.log.runs);
    await tick();
    assert.deepEqual(s.log.closes, [SID]);
    assert.deepEqual(s.toolNotes(), ["ui/notifications/tool-input"]);
    assert.equal(s.log.calls.length, 1);
  });
});
