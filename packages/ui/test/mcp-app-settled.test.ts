// The end of an MCP App opened by a parent (api/mcp-app-settled.ts, #183), driven with a fake adapter object.
// Synthetic values only: no real Host, no real adapter, no Center.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  createMcpAppAuthEntry, createMcpAppSettledTracker, mcpAppAuthOutcomeOf, mcpAppOutcomeOfResult,
  type McpAppAdapter, type McpAppAuthSession, type McpAppSettled,
} from "../api/mcp-app-settled";

interface ToolResult { content: Array<{ type: "text"; text: string }>; structuredContent: Record<string, unknown>; _meta?: Record<string, unknown>; isError?: boolean }

const SETTLED_KEYS = ["requestId", "outcome"];
const REQ = { requestId: "open-1" };
const VIEW = "kuroco/auth/view";
const tick = () => new Promise((r) => setTimeout(r, 0));

const res = (structuredContent: Record<string, unknown>, view?: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text: "text-secret" }],
  structuredContent,
  ...(view ? { _meta: { [VIEW]: view } } : {}),
});
const DONE = res({ agent: "agent-x", state: "done", status: { state: "authenticated" } }, { attemptId: "att-secret", status: { detail: "detail-secret" } });
const CANCELLED = res({ agent: "agent-x", state: "failed", error: { code: "auth_cancelled", category: "cat-x" } }, { error: { message: "message-secret" } });
const FAILED = res({ agent: "agent-x", state: "failed", error: { code: "auth_other", category: "cat-x" } }, { error: { message: "message-secret" } });
const INTERACTION = res({ agent: "agent-x", state: "interaction", request: { kind: "kind-x" } }, { requestId: "adapter-req-secret", request: { url: "https://secret.example" } });
const PENDING = res({ agent: "agent-x", state: "pending" });

/** An adapter whose answers the test decides, call by call (index = order of callTool). */
function createFakeHost() {
  const log = { calls: [] as { name: string; args: unknown }[], closes: 0 };
  const waits: { done: (r: unknown) => void; fail: (e: Error) => void }[] = [];
  const host: McpAppAdapter = {
    callTool: (name, args) => {
      log.calls.push({ name, args });
      return new Promise<unknown>((done, fail) => void waits.push({ done, fail }));
    },
    close: async () => {
      log.closes++;
    },
  };
  return { host, log, answer: (i: number, r: unknown) => waits[i]!.done(r), reject: (i: number, e: Error) => waits[i]!.fail(e) };
}

function setup() {
  const seen: McpAppSettled[] = [];
  const tracker = createMcpAppSettledTracker((s) => void seen.push(s));
  return { seen, tracker, ...createFakeHost() };
}

describe("mcp app settled tracker (state of the callTool result)", () => {
  test("mcpAppOutcomeOfResult reads structuredContent.state only", () => {
    assert.equal(mcpAppOutcomeOfResult(DONE), "completed");
    assert.equal(mcpAppOutcomeOfResult(CANCELLED), "cancelled");
    assert.equal(mcpAppOutcomeOfResult(FAILED), "failed");
    assert.equal(mcpAppOutcomeOfResult(res({ state: "failed" })), "failed");
    for (const r of [INTERACTION, PENDING, res({ state: "other" }), res({}), res({ state: 1 })]) assert.equal(mcpAppOutcomeOfResult(r), null);
    // A terminal state in `_meta` alone is not read, and isError alone is not an end.
    assert.equal(mcpAppOutcomeOfResult({ ...PENDING, _meta: { [VIEW]: { state: "done" } } }), null);
    assert.equal(mcpAppOutcomeOfResult({ ...PENDING, isError: true }), null);
    // The adapter's caught-failure shape (no state): not an end.
    assert.equal(mcpAppOutcomeOfResult({ ...res({ error: { code: "unknown_tool", category: "cat-x" } }), isError: true }), null);
    // 'done' is completed whatever status.state says; the caller reads the status again.
    assert.equal(mcpAppOutcomeOfResult(res({ agent: "agent-x", state: "done", status: { state: "invalid" } })), "completed");
    for (const v of [undefined, null, "done", 1, [], { structuredContent: [] }, { structuredContent: "done" }]) assert.equal(mcpAppOutcomeOfResult(v), null);
  });

  test("the caller's side: closed is cancelled, failed stays failed and is never unavailable", () => {
    assert.equal(mcpAppAuthOutcomeOf("completed"), "completed");
    assert.equal(mcpAppAuthOutcomeOf("cancelled"), "cancelled");
    assert.equal(mcpAppAuthOutcomeOf("closed"), "cancelled");
    assert.equal(mcpAppAuthOutcomeOf("failed"), "failed");
    for (const o of ["completed", "cancelled", "failed", "closed"] as const) assert.notEqual(mcpAppAuthOutcomeOf(o), "unavailable");
  });

  test("interaction and pending tell nothing; done is completed, once; results go back unchanged", async () => {
    const s = setup();
    s.tracker.open(REQ);
    const p1 = s.tracker.call(s.host, "kuroco_auth_start", { agent: "agent-x", values: { key: "arg-secret" } });
    s.answer(0, INTERACTION);
    assert.equal(await p1, INTERACTION);
    const p2 = s.tracker.call(s.host, "kuroco_auth_respond", { response: "arg-secret" });
    s.answer(1, PENDING);
    assert.equal(await p2, PENDING);
    assert.deepEqual(s.seen, []);
    assert.equal(s.tracker.pending, true);
    const p3 = s.tracker.call(s.host, "kuroco_auth_respond", { response: "arg-secret" });
    s.answer(2, DONE);
    assert.equal(await p3, DONE);
    assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "completed" }]);
    assert.equal(s.tracker.pending, false);
    assert.deepEqual(s.log.calls.map((c) => c.name), ["kuroco_auth_start", "kuroco_auth_respond", "kuroco_auth_respond"]);
  });

  test("failed with auth_cancelled is cancelled; another code is failed", async () => {
    for (const [answer, outcome] of [[CANCELLED, "cancelled"], [FAILED, "failed"]] as const) {
      const s = setup();
      s.tracker.open(REQ);
      const p = s.tracker.call(s.host, "kuroco_auth_cancel", {});
      s.answer(0, answer);
      await p;
      assert.deepEqual(s.seen, [{ requestId: "open-1", outcome }]);
    }
  });

  test("overlapping calls settle once; a call after the end is forwarded and tells nothing", async () => {
    const s = setup();
    s.tracker.open(REQ);
    const p1 = s.tracker.call(s.host, "kuroco_auth_respond", {});
    const p2 = s.tracker.call(s.host, "kuroco_auth_cancel", {});
    s.answer(1, CANCELLED);
    await p2;
    s.answer(0, FAILED);
    await p1;
    const late = s.tracker.call(s.host, "kuroco_auth_cancel", {});
    s.answer(2, res({ state: "failed", error: { code: "auth_interaction_invalid", category: "cat-x" } }));
    await late;
    assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "cancelled" }]);
    assert.equal(s.log.calls.length, 3);
  });

  test("a throw is failed, once, and is thrown on; no retry; closing afterwards adds nothing", async () => {
    const s = setup();
    s.tracker.open(REQ);
    const p = s.tracker.call(s.host, "kuroco_auth_start", {});
    s.reject(0, new Error("boom-secret"));
    await assert.rejects(p, /boom-secret/);
    assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "failed" }]);
    assert.equal(JSON.stringify(s.seen[0]).includes("secret"), false);
    assert.equal(s.tracker.pending, false);
    assert.equal(s.log.calls.length, 1);
    await s.tracker.close(s.host);
    assert.equal(s.seen.length, 1);
    assert.equal(s.log.closes, 1);
  });

  test("closing after the end calls the adapter's close and adds no second notice", async () => {
    const s = setup();
    s.tracker.open(REQ);
    const p = s.tracker.call(s.host, "kuroco_auth_start", {});
    s.answer(0, DONE);
    await p;
    await s.tracker.close(s.host);
    assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "completed" }]);
    assert.equal(s.log.closes, 1);
  });

  test("closing while pending is closed, once; the late answer adds nothing", async () => {
    for (const late of [DONE, CANCELLED, FAILED]) {
      const s = setup();
      s.tracker.open(REQ);
      const p = s.tracker.call(s.host, "kuroco_auth_start", {});
      await s.tracker.close(s.host);
      assert.equal(s.log.closes, 1);
      s.answer(0, late);
      assert.equal(await p, late);
      await tick();
      assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "closed" }]);
    }
  });

  test("closing with nothing pending tells nothing; a call without an open request tells nothing", async () => {
    const s = setup();
    const p = s.tracker.call(s.host, "kuroco_auth_status", {});
    s.answer(0, DONE);
    await p;
    await s.tracker.close(s.host);
    assert.deepEqual(s.seen, []);
    assert.equal(s.log.closes, 1);
  });

  test("a second open while one is pending is refused; after the end a new open works", async () => {
    const s = setup();
    s.tracker.open(REQ);
    assert.throws(() => s.tracker.open({ requestId: "open-2" }), /already pending/);
    const p = s.tracker.call(s.host, "kuroco_auth_start", {});
    s.answer(0, DONE);
    await p;
    s.tracker.open({ requestId: "open-2" });
    const p2 = s.tracker.call(s.host, "kuroco_auth_start", {});
    s.answer(1, FAILED);
    await p2;
    assert.deepEqual(s.seen, [{ requestId: "open-1", outcome: "completed" }, { requestId: "open-2", outcome: "failed" }]);
  });

  test("every notice has exactly requestId and outcome: nothing of the result, the view or the arguments", async () => {
    for (const answer of [DONE, CANCELLED, FAILED]) {
      const s = setup();
      s.tracker.open(REQ);
      const p = s.tracker.call(s.host, "kuroco_auth_respond", { response: "arg-secret" });
      s.answer(0, answer);
      await p;
      assert.equal(s.seen.length, 1);
      assert.deepEqual(Object.keys(s.seen[0]!).sort(), [...SETTLED_KEYS].sort());
      const text = JSON.stringify(s.seen[0]);
      for (const word of ["secret", "agent-x", "auth_", "cat-x", "authenticated", "kuroco"]) assert.equal(text.includes(word), false, word);
    }
  });
});

function entrySetup(withHost = true) {
  const f = createFakeHost();
  const sessions: McpAppAuthSession[] = [];
  const ids: string[] = [];
  let n = 0;
  const show = createMcpAppAuthEntry({
    host: withHost ? f.host : null,
    nextRequestId: () => {
      const id = `open-${++n}`;
      ids.push(id);
      return id;
    },
    onShown: (s) => void sessions.push(s),
  });
  return { ...f, sessions, ids, show };
}

describe("mcp app auth entry (showAuthApp on the tracker, 4 outcomes)", () => {
  test("no host: unavailable before any open; nothing is opened, shown, called or closed", async () => {
    const s = entrySetup(false);
    assert.equal(await s.show(), "unavailable");
    assert.deepEqual([s.ids.length, s.sessions.length, s.log.calls.length, s.log.closes], [0, 0, 0, 0]);
  });

  test("interaction does not resolve; done resolves completed, once; the App is shown once", async () => {
    const s = entrySetup();
    let got: string | null = null;
    const run = s.show().then((o) => (got = o));
    const app = s.sessions[0]!;
    assert.equal(app.requestId, "open-1");
    const p1 = app.call("kuroco_auth_start", { agent: "agent-x" });
    s.answer(0, INTERACTION);
    assert.equal(await p1, INTERACTION);
    await tick();
    assert.equal(got, null);
    const p2 = app.call("kuroco_auth_respond", { agent: "agent-x" });
    s.answer(1, DONE);
    assert.equal(await p2, DONE);
    assert.equal(await run, "completed");
    assert.deepEqual([s.sessions.length, s.ids.length, s.log.calls.length, s.log.closes], [1, 1, 2, 0]);
  });

  test("auth_cancelled resolves cancelled", async () => {
    const s = entrySetup();
    const run = s.show();
    const p = s.sessions[0]!.call("kuroco_auth_cancel", {});
    s.answer(0, CANCELLED);
    await p;
    assert.equal(await run, "cancelled");
  });

  test("closed while pending: cancelled, the adapter's close is called once, the late answer goes back unchanged", async () => {
    const s = entrySetup();
    const run = s.show();
    const app = s.sessions[0]!;
    const p = app.call("kuroco_auth_start", {});
    await app.close();
    assert.equal(await run, "cancelled");
    s.answer(0, DONE);
    assert.equal(await p, DONE);
    assert.equal(s.log.closes, 1);
  });

  test("failed resolves failed, never unavailable", async () => {
    const s = entrySetup();
    const run = s.show();
    const p = s.sessions[0]!.call("kuroco_auth_start", {});
    s.answer(0, FAILED);
    await p;
    assert.equal(await run, "failed");
  });

  test("a throw of callTool: failed once, thrown on to the View only, no retry, only the outcome word comes out", async () => {
    const s = entrySetup();
    const run = s.show();
    const p = s.sessions[0]!.call("kuroco_auth_start", {});
    s.reject(0, new Error("boom-secret"));
    await assert.rejects(p, /boom-secret/);
    const o = await run;
    assert.equal(o, "failed");
    assert.equal(s.log.calls.length, 1);
  });

  test("two shows have their own request ids and end independently", async () => {
    const s = entrySetup();
    const run1 = s.show();
    const run2 = s.show();
    assert.deepEqual(s.sessions.map((x) => x.requestId), ["open-1", "open-2"]);
    const p2 = s.sessions[1]!.call("kuroco_auth_cancel", {});
    s.answer(0, CANCELLED);
    await p2;
    assert.equal(await run2, "cancelled");
    const p1 = s.sessions[0]!.call("kuroco_auth_start", {});
    s.answer(1, DONE);
    await p1;
    assert.equal(await run1, "completed");
  });
});
