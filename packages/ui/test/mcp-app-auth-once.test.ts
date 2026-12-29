// One end per auth request (createMcpAppAuthOnce in api/mcp-app-settled-deps.ts, #183), as the Panel uses it.
// Synthetic values only: no real Host, no real adapter, no Center, no .vue mount.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createMcpAppAuthOnce, withMcpAppSettled } from "../api/mcp-app-settled-deps";
import type { McpAppSettled } from "../api/mcp-app-settled";

interface Answer { status: string; result: unknown }
const DONE: Answer = { status: "OK", result: { content: [{ type: "text", text: "text-secret" }], structuredContent: { state: "done" } } };

// What openApp does with one request id: begin, wrap the deps, and hand back what the Host would call.
function panel(kept?: number) {
  const seen: McpAppSettled[] = [];
  const log = { calls: 0, closes: [] as string[] };
  const begin = createMcpAppAuthOnce(kept);
  const open = (asked: string | null | undefined, sessionId: string, answer: Answer = DONE) => {
    const auth = begin(asked, (s) => void seen.push(s));
    const deps = withMcpAppSettled(
      {
        callTool: async (_secretArg: string) => {
          log.calls++;
          return answer;
        },
        close: async (id: string) => {
          log.closes.push(id);
          return true;
        },
      },
      auth.requestId,
      auth.settle,
    );
    // As the Panel: the same id again starts nothing, so the Host of that open never exists.
    const notStarted = async (): Promise<never> => {
      throw new Error("not started");
    };
    if (auth.repeat) return { auth, started: false, run: notStarted, close: notStarted };
    return { auth, started: true, run: () => deps.callTool("arg-secret"), close: () => deps.close(sessionId) };
  };
  return { seen, log, open };
}

describe("mcp app auth once (one end per auth request in the Panel)", () => {
  test("control: one open, done, close: completed once", async () => {
    const p = panel();
    const a = p.open("parent-1", "sess-1");
    assert.equal(a.auth.requestId, "parent-1");
    assert.equal(await a.run(), DONE);
    await a.close();
    assert.deepEqual(p.seen, [{ requestId: "parent-1", outcome: "completed" }]);
    assert.deepEqual(p.log.closes, ["sess-1"]);
  });

  test("the same id opened again while the first is open starts nothing: no second call, close or end", async () => {
    const p = panel();
    const a = p.open("parent-1", "sess-1");
    assert.equal(a.auth.repeat, false);
    const b = p.open("parent-1", "sess-2");
    assert.equal(b.auth.repeat, true);
    assert.equal(b.auth.requestId, null);
    assert.equal(b.started, false);
    b.auth.fail();
    assert.deepEqual(p.seen, []);
    // The first App is untouched and ends its request once.
    assert.equal(await a.run(), DONE);
    await a.close();
    assert.deepEqual(p.seen, [{ requestId: "parent-1", outcome: "completed" }]);
    assert.equal(p.log.calls, 1);
    assert.deepEqual(p.log.closes, ["sess-1"]);
  });

  test("the same id opened again after its end starts nothing either", async () => {
    const p = panel();
    const a = p.open("parent-1", "sess-1");
    await a.close();
    const b = p.open("parent-1", "sess-2");
    assert.equal(b.auth.repeat, true);
    assert.equal(b.started, false);
    b.auth.fail();
    assert.deepEqual(p.seen, [{ requestId: "parent-1", outcome: "closed" }]);
    assert.equal(p.log.calls, 0);
    assert.deepEqual(p.log.closes, ["sess-1"]);
  });

  test("without an id the same open may repeat: never a repeat, as before", () => {
    const begin = createMcpAppAuthOnce();
    for (const id of [null, undefined, "", null]) assert.equal(begin(id, () => {}).repeat, false);
  });

  test("the id is fixed at the start: a later change of the prop does not move the notice", async () => {
    const p = panel();
    const props = { authRequestId: "parent-1" as string | null };
    const a = p.open(props.authRequestId, "sess-1");
    props.authRequestId = "parent-2";
    assert.deepEqual(p.seen, []);
    // An explicit open with the new id: the old App is closed first, then the new request is observed.
    await a.close();
    const b = p.open(props.authRequestId, "sess-2");
    assert.equal(await b.run(), DONE);
    assert.deepEqual(p.seen, [
      { requestId: "parent-1", outcome: "closed" },
      { requestId: "parent-2", outcome: "completed" },
    ]);
  });

  test("a throw after the tracker exists: failed once, and the close that follows adds nothing", async () => {
    const p = panel();
    const a = p.open("parent-1", "sess-1");
    const error = new Error("message-secret");
    try {
      throw error;
    } catch {
      a.auth.fail();
      await a.close();
    }
    a.auth.fail();
    await a.close();
    assert.deepEqual(p.seen, [{ requestId: "parent-1", outcome: "failed" }]);
    assert.deepEqual(Object.keys(p.seen[0]!).sort(), ["outcome", "requestId"]);
    assert.ok(!JSON.stringify(p.seen).includes("secret"));
    assert.equal(p.log.closes[0], "sess-1");
  });

  test("a throw before the tracker exists: failed once", () => {
    const seen: McpAppSettled[] = [];
    const auth = createMcpAppAuthOnce()("parent-1", (s) => void seen.push(s));
    auth.fail();
    auth.fail();
    assert.deepEqual(seen, [{ requestId: "parent-1", outcome: "failed" }]);
  });

  test("without an id nothing is told, also on a failure", async () => {
    const p = panel();
    for (const id of [null, undefined, ""]) {
      const a = p.open(id, "sess-1");
      assert.equal(a.auth.requestId, null);
      await a.run();
      a.auth.fail();
      await a.close();
    }
    assert.deepEqual(p.seen, []);
  });

  test("two requests keep their own ends: a failure of one tells nothing about the other", async () => {
    const p = panel();
    const a = p.open("parent-1", "sess-1");
    const b = p.open("parent-2", "sess-2");
    a.auth.fail();
    assert.deepEqual(p.seen, [{ requestId: "parent-1", outcome: "failed" }]);
    await b.run();
    assert.deepEqual(p.seen[1], { requestId: "parent-2", outcome: "completed" });
    assert.equal(p.seen.length, 2);
  });

  test("only the newest ids are remembered: the memory is bounded", () => {
    const p = panel(2);
    for (const id of ["a", "b", "c"]) assert.equal(p.open(id, "s").auth.requestId, id);
    // b and c are still remembered; a was dropped as the oldest, so it would be observed again.
    assert.equal(p.open("c", "s").auth.requestId, null);
    assert.equal(p.open("b", "s").auth.requestId, null);
    assert.equal(p.open("a", "s").auth.requestId, "a");
  });
});
