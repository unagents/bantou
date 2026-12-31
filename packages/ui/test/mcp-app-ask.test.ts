// The consents of one opened MCP App (docs/design/mcp-apps-host.md chapter 6): the request on screen is never replaced, and an
// answer goes only to the request whose id it names.
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createMcpAppAskQueue, MCP_APP_ASK_MAX_WAITING, type McpAppAsk } from "../api/mcp-app-ask";

function setup() {
  const shown: (McpAppAsk | null)[] = [];
  const q = createMcpAppAskQueue((a) => void shown.push(a));
  const now = () => shown.at(-1) ?? null;
  return { q, shown, now };
}
/** The state of a promise right now: its value, or "pending". */
const state = async (p: Promise<boolean>) => Promise.race([p, new Promise<"pending">((r) => setTimeout(() => r("pending"), 5))]);

describe("mcp app ask queue", () => {
  test("a second request does not replace the one on screen, and waits its turn", async () => {
    const { q, now } = setup();
    const a = q.request("tool", "A", "a");
    const first = now()!;
    const b = q.request("link", "B", "b");
    assert.deepEqual(now(), first);
    assert.equal(first.text, "A");
    assert.equal(await state(a), "pending");
    assert.equal(await state(b), "pending");

    assert.equal(q.answer(first.id, true), true);
    assert.equal(await a, true);
    assert.equal(await state(b), "pending");
    const second = now()!;
    assert.equal(second.text, "B");
    assert.equal(second.kind, "link");
    assert.notEqual(second.id, first.id);

    assert.equal(q.answer(second.id, false), true);
    assert.equal(await b, false);
    assert.equal(now(), null);
  });

  test("an answer for another id than the one on screen does nothing", async () => {
    const { q, now } = setup();
    const a = q.request("tool", "A", "a");
    const first = now()!;
    const b = q.request("tool", "B", "b");
    assert.equal(q.answer(first.id + 1, true), false); // the id of the waiting request
    assert.equal(q.answer(999, true), false);
    assert.equal(await state(a), "pending");
    assert.equal(await state(b), "pending");
    assert.deepEqual(now(), first);

    // A press drawn for the first request, arriving after it was answered, does not consent to the second.
    assert.equal(q.answer(first.id, false), true);
    assert.equal(q.answer(first.id, true), false);
    assert.equal(await a, false);
    assert.equal(await state(b), "pending");
    assert.equal(now()!.text, "B");
  });

  test("refuseAll refuses the request on screen and all that wait", async () => {
    const { q, now } = setup();
    const ps = [q.request("tool", "A", ""), q.request("tool", "B", ""), q.request("link", "C", "")];
    const first = now()!;
    q.refuseAll();
    assert.deepEqual(await Promise.all(ps), [false, false, false]);
    assert.equal(now(), null);
    assert.equal(q.answer(first.id, true), false);
    // Usable again afterwards.
    const d = q.request("tool", "D", "");
    assert.equal(now()!.text, "D");
    assert.equal(q.answer(now()!.id, true), true);
    assert.equal(await d, true);
  });

  test("refuseAll with nothing asked shows nothing", () => {
    const { q, shown } = setup();
    q.refuseAll();
    assert.deepEqual(shown, []);
  });

  test("more than the limit of waiting requests are refused at once", async () => {
    const { q, now } = setup();
    const first = q.request("tool", "0", "");
    const waiting = Array.from({ length: MCP_APP_ASK_MAX_WAITING }, (_, i) => q.request("tool", String(i + 1), ""));
    const over = q.request("tool", "over", "");
    assert.equal(await over, false);
    assert.equal(await state(first), "pending");
    assert.equal(await state(waiting.at(-1)!), "pending");
    assert.equal(now()!.text, "0");
    q.refuseAll();
    assert.deepEqual(await Promise.all([first, ...waiting]), Array(MCP_APP_ASK_MAX_WAITING + 1).fill(false));
  });

  test("#268: the request on screen is withdrawn by its signal: refused, the next one is shown, a late press answers nothing", async () => {
    const { q, now } = setup();
    const stop = new AbortController();
    const a = q.request("tool", "A", "a", stop.signal);
    const first = now()!;
    const b = q.request("link", "B", "b");
    stop.abort();
    assert.equal(await a, false);
    assert.equal(now()!.text, "B");
    // A press drawn for the withdrawn request does not consent to the one shown now.
    assert.equal(q.answer(first.id, true), false);
    assert.equal(await state(b), "pending");
    assert.equal(q.answer(now()!.id, true), true);
    assert.equal(await b, true);
    assert.equal(now(), null);
  });

  test("#268: a waiting request is withdrawn by its signal: it is never shown, and the one on screen stays", async () => {
    const { q, shown, now } = setup();
    const stop = new AbortController();
    const a = q.request("tool", "A", "a");
    const first = now()!;
    const b = q.request("tool", "B", "b", stop.signal);
    const c = q.request("tool", "C", "c");
    stop.abort();
    assert.equal(await b, false);
    assert.deepEqual(now(), first);
    assert.equal(await state(a), "pending");
    assert.equal(q.answer(first.id, true), true);
    assert.equal(now()!.text, "C");
    assert.equal(q.answer(now()!.id, false), true);
    assert.equal(await c, false);
    assert.ok(!shown.some((x) => x?.text === "B"));
  });

  test("#268: a signal already aborted shows nothing; a signal aborted after the answer changes nothing", async () => {
    const { q, shown, now } = setup();
    const gone = new AbortController();
    gone.abort();
    assert.equal(await q.request("tool", "A", "a", gone.signal), false);
    assert.deepEqual(shown, []);

    const stop = new AbortController();
    const b = q.request("tool", "B", "b", stop.signal);
    const c = q.request("tool", "C", "c");
    assert.equal(q.answer(now()!.id, true), true);
    assert.equal(await b, true);
    stop.abort();
    assert.equal(now()!.text, "C");
    assert.equal(await state(c), "pending");
  });
});
