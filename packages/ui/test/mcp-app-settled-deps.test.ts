// The settled tracker between the Host and its deps (api/mcp-app-settled-deps.ts, #183), driven with fake deps.
// Synthetic values only: no real Host, no real adapter, no Center.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { withMcpAppSettled } from "../api/mcp-app-settled-deps";
import type { McpAppSettled } from "../api/mcp-app-settled";

interface Answer { status: string; result: unknown }
type CallArgs = [appSessionId: string, callId: string, name: string, args: unknown, origin: "USER" | "VIEW"];

const tick = () => new Promise((r) => setTimeout(r, 0));
const ok = (structuredContent: Record<string, unknown>, extra: Record<string, unknown> = {}): Answer => ({
  status: "OK",
  result: { content: [{ type: "text", text: "text-secret" }], structuredContent, _meta: { view: { message: "message-secret" } }, ...extra },
});
const DONE = ok({ agent: "agent-x", state: "done" });
const CANCELLED = ok({ state: "failed", error: { code: "auth_cancelled" } });
const FAILED = ok({ state: "failed", error: { code: "auth_other", message: "message-secret" } });
const PENDING = ok({ state: "pending" });

function setup(requestId: string | null) {
  const seen: McpAppSettled[] = [];
  const log = { calls: [] as CallArgs[], closes: [] as string[] };
  const waits: { done: (r: Answer) => void; fail: (e: Error) => void }[] = [];
  const raw = {
    callTool: (...a: CallArgs) => {
      log.calls.push(a);
      return new Promise<Answer>((done, fail) => void waits.push({ done, fail }));
    },
    close: async (id: string) => {
      log.closes.push(id);
      return true;
    },
  };
  const deps = withMcpAppSettled(raw, requestId, (s) => void seen.push(s));
  return { seen, log, raw, deps, answer: (i: number, r: Answer) => waits[i]!.done(r), reject: (i: number, e: Error) => waits[i]!.fail(e) };
}
const call = (s: ReturnType<typeof setup>, origin: "USER" | "VIEW" = "VIEW", n = 1) => s.deps.callTool("sess-1", `call-${n}`, "tool-x", { secret: "arg-secret" }, origin);

describe("mcp app settled deps (tracker between the Host and callTool / close)", () => {
  test("without a requestId the deps go back as they are and nothing is noticed", async () => {
    for (const id of [null, ""]) {
      const s = setup(id);
      assert.equal(s.deps.callTool, s.raw.callTool);
      assert.equal(s.deps.close, s.raw.close);
      const p = call(s);
      s.answer(0, DONE);
      assert.equal(await p, DONE);
      assert.equal(await s.deps.close("sess-1"), true);
      assert.deepEqual(s.seen, []);
    }
  });

  test("the arguments reach the dep unchanged and the answer comes back as the same object", async () => {
    const s = setup("parent-1");
    const p = call(s, "USER");
    s.answer(0, PENDING);
    assert.equal(await p, PENDING);
    assert.deepEqual(s.log.calls, [["sess-1", "call-1", "tool-x", { secret: "arg-secret" }, "USER"]]);
    assert.deepEqual(s.seen, []);
  });

  test("state of result.structuredContent decides: done, auth_cancelled, other failure", async () => {
    for (const [r, outcome] of [[DONE, "completed"], [CANCELLED, "cancelled"], [FAILED, "failed"]] as const) {
      const s = setup("parent-1");
      const p = call(s);
      s.answer(0, r);
      assert.equal(await p, r);
      assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome }]);
    }
  });

  test("a VIEW call and a USER call of the same request are both observed, one notice in all", async () => {
    const s = setup("parent-1");
    const a = call(s, "VIEW", 1);
    s.answer(0, PENDING);
    await a;
    const b = call(s, "USER", 2);
    s.answer(1, DONE);
    await b;
    const c = call(s, "VIEW", 3);
    s.answer(2, FAILED);
    assert.equal(await c, FAILED);
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "completed" }]);
  });

  test("a status that is not OK is failed once, and the answer is returned, not thrown", async () => {
    for (const status of ["FORBIDDEN", "TIMEOUT", "ERROR"]) {
      const s = setup("parent-1");
      const bad: Answer = { status, result: { structuredContent: { state: "done" } } };
      const p = call(s);
      s.answer(0, bad);
      assert.equal(await p, bad);
      assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "failed" }]);
      assert.equal(s.log.calls.length, 1);
    }
  });

  test("a throw is failed once, thrown again as it is, and not retried", async () => {
    const s = setup("parent-1");
    const err = new Error("error-secret");
    const p = call(s);
    s.reject(0, err);
    await assert.rejects(p, (e) => e === err);
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "failed" }]);
    assert.equal(s.log.calls.length, 1);
  });

  test("isError without a state, and a state in _meta alone, are not an end", async () => {
    const s = setup("parent-1");
    const a = call(s, "VIEW", 1);
    s.answer(0, ok({}, { isError: true }));
    await a;
    const b = call(s, "VIEW", 2);
    s.answer(1, { status: "OK", result: { structuredContent: { state: "pending" }, _meta: { view: { state: "done" } } } });
    await b;
    const c = call(s, "VIEW", 3);
    s.answer(2, { status: "OK", result: null });
    await c;
    assert.deepEqual(s.seen, []);
  });

  test("the wrapper is not read as the result: a state beside status is not an end", async () => {
    const s = setup("parent-1");
    const p = call(s);
    s.answer(0, { status: "OK", result: {}, structuredContent: { state: "done" } } as Answer);
    await p;
    assert.deepEqual(s.seen, []);
  });

  test("close while pending is closed once, the dep is closed once with the session id", async () => {
    const s = setup("parent-1");
    assert.equal(await s.deps.close("sess-1"), true);
    assert.equal(await s.deps.close("sess-1"), true);
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "closed" }]);
    assert.deepEqual(s.log.closes, ["sess-1", "sess-1"]);
  });

  test("an answer that arrives after the close adds no notice", async () => {
    const s = setup("parent-1");
    const p = call(s);
    await s.deps.close("sess-1");
    s.answer(0, DONE);
    assert.equal(await p, DONE);
    await tick();
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "closed" }]);
  });

  test("a close after the end adds no notice", async () => {
    const s = setup("parent-1");
    const p = call(s);
    s.answer(0, CANCELLED);
    await p;
    await s.deps.close("sess-1");
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "cancelled" }]);
    assert.deepEqual(s.log.closes, ["sess-1"]);
  });

  test("overlapping calls: the first end wins, the later answers add nothing", async () => {
    const s = setup("parent-1");
    const a = call(s, "VIEW", 1);
    const b = call(s, "USER", 2);
    s.answer(1, FAILED);
    await b;
    s.answer(0, DONE);
    await a;
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "failed" }]);
  });

  test("the notice has requestId and outcome only, and no secret text", async () => {
    const s = setup("parent-1");
    const a = call(s);
    s.answer(0, FAILED);
    await a;
    const t = setup("parent-2");
    const b = call(t);
    t.reject(0, new Error("error-secret"));
    await b.catch(() => {});
    for (const n of [...s.seen, ...t.seen]) assert.deepEqual(Object.keys(n).sort(), ["outcome", "requestId"]);
    assert.ok(!/secret|agent-x|auth_other/.test(JSON.stringify([...s.seen, ...t.seen])));
  });

  test("two requests keep their own notices", async () => {
    const s = setup("parent-1");
    const t = setup("parent-2");
    const a = call(s);
    const b = call(t);
    t.answer(0, DONE);
    await b;
    assert.deepEqual(s.seen, []);
    s.answer(0, CANCELLED);
    await a;
    assert.deepEqual(s.seen, [{ requestId: "parent-1", outcome: "cancelled" }]);
    assert.deepEqual(t.seen, [{ requestId: "parent-2", outcome: "completed" }]);
  });
});
