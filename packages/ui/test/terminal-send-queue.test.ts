import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createTerminalSendQueue, INPUT_BATCH_MS, type TerminalSend } from "../composables/terminalSendQueue";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (it: TerminalSend) => (it.kind === "input" ? `${it.session}:${JSON.stringify(new TextDecoder().decode(it.bytes))}` : `${it.session}:${it.cols}x${it.rows}`);

/** A queue whose timer and requests are driven by hand. */
function rig(o: { maxBytes?: number } = {}) {
  const timers: { fn: () => void; ms: number }[] = [];
  const calls: { item: TerminalSend; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const sent: string[] = [];
  const errors: string[] = [];
  const q = createTerminalSendQueue({
    send: (item) => new Promise<void>((resolve, reject) => calls.push({ item, resolve, reject })),
    onSent: (it) => sent.push(text(it)),
    onError: (it, e) => errors.push(`${text(it)} ${String(e)}`),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    ...o,
  });
  const tick = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return {
    q,
    timers,
    calls,
    sent,
    errors,
    tick,
    input: (session: string, s: string) => q.push({ kind: "input", session, bytes: bytes(s) }),
    /** Let the batch timer fire. */
    fire: async () => {
      timers.shift()!.fn();
      await tick();
    },
    /** Answer the request on its way. */
    answer: async (error?: unknown) => {
      const c = calls[calls.length - 1]!;
      if (error === undefined) c.resolve();
      else c.reject(error);
      await tick();
    },
    requests: () => calls.map((c) => text(c.item)),
  };
}

describe("terminal send queue", () => {
  test("the wait is short enough not to be felt", () => {
    assert.ok(INPUT_BATCH_MS > 0 && INPUT_BATCH_MS <= 10);
  });

  test("inputs made within the wait go as one request, in the order typed", async () => {
    const r = rig();
    r.input("s", "a");
    r.input("s", "\x1b\r"); // shift+enter
    r.input("s", "b\r");
    assert.equal(r.calls.length, 0, "nothing before the wait is over");
    assert.deepEqual(r.timers.map((t) => t.ms), [INPUT_BATCH_MS], "one timer");
    await r.fire();
    assert.deepEqual(r.requests(), ['s:"a\\u001b\\rb\\r"']);
    await r.answer();
    assert.deepEqual(r.sent, ['s:"a\\u001b\\rb\\r"']);
    assert.equal(r.q.idle(), true);
  });

  test("one request at a time: what is typed while one is on its way goes as one, right after it settles", async () => {
    const r = rig();
    r.input("s", "1");
    await r.fire();
    r.input("s", "2");
    r.input("s", "\x03"); // ctrl+c
    r.input("s", "3");
    assert.equal(r.calls.length, 1, "the next waits for the answer");
    assert.equal(r.timers.length, 0, "no second timer while a request is out");
    await r.answer();
    assert.deepEqual(r.requests(), ['s:"1"', 's:"2\\u00033"']);
    assert.equal(r.timers.length, 0, "no further wait after a request");
    await r.answer();
    assert.equal(r.q.idle(), true);
    // after a pause the next input waits again
    r.input("s", "4");
    assert.equal(r.timers.length, 1);
    await r.fire();
    assert.deepEqual(r.requests().at(-1), 's:"4"');
  });

  test("the bytes arrive whole and in order (multi-byte text of an IME commit, a paste, raw bytes)", async () => {
    const r = rig();
    const paste = "x".repeat(10_000);
    r.input("s", "日本語");
    r.input("s", paste);
    r.q.push({ kind: "input", session: "s", bytes: new Uint8Array([0xff, 0x00, 0x80]) });
    await r.fire();
    const it = r.calls[0]!.item;
    assert.ok(it.kind === "input");
    assert.deepEqual([...it.bytes], [...bytes("日本語"), ...bytes(paste), 0xff, 0x00, 0x80]);
  });

  test("inputs are joined up to the limit only; one larger than the limit goes alone and whole", async () => {
    const r = rig({ maxBytes: 4 });
    r.input("s", "ab");
    r.input("s", "cd");
    r.input("s", "e");
    r.input("s", "0123456789");
    r.input("s", "f");
    await r.fire();
    await r.answer();
    await r.answer();
    await r.answer();
    await r.answer();
    assert.deepEqual(r.sent, ['s:"abcd"', 's:"e"', 's:"0123456789"', 's:"f"']);
  });

  test("a resize keeps its place: inputs are not joined across it", async () => {
    const r = rig();
    r.input("s", "a");
    r.q.push({ kind: "resize", session: "s", cols: 80, rows: 24 });
    r.input("s", "b");
    r.input("s", "c");
    await r.fire();
    await r.answer();
    await r.answer();
    await r.answer();
    assert.deepEqual(r.sent, ['s:"a"', "s:80x24", 's:"bc"']);
  });

  test("a session switch: the rest for the session left goes to that session, never to the new one", async () => {
    const r = rig();
    r.input("old", "1");
    await r.fire();
    r.input("old", "2");
    r.input("old", "3");
    // the view now shows another session
    r.q.push({ kind: "resize", session: "new", cols: 100, rows: 30 });
    r.input("new", "x");
    r.input("old", "late"); // not joined back into the earlier "old" input
    await r.answer();
    await r.answer();
    await r.answer();
    await r.answer();
    await r.answer();
    assert.deepEqual(r.sent, ['old:"1"', 'old:"23"', "new:100x30", 'new:"x"', 'old:"late"']);
  });

  test("two sessions typed within one wait are two requests", async () => {
    const r = rig();
    r.input("a", "1");
    r.input("b", "2");
    await r.fire();
    await r.answer();
    await r.answer();
    assert.deepEqual(r.sent, ['a:"1"', 'b:"2"']);
  });

  test("a failed request is reported with what did not arrive, is not sent again, and the rest still goes in order", async () => {
    const r = rig();
    r.input("s", "a");
    await r.fire();
    r.input("s", "b");
    await r.answer(new Error("center busy"));
    assert.deepEqual(r.errors, ['s:"a" Error: center busy']);
    assert.deepEqual(r.requests(), ['s:"a"', 's:"b"']);
    await r.answer();
    assert.deepEqual(r.sent, ['s:"b"']);
    r.q.push({ kind: "resize", session: "s", cols: 1, rows: 1 });
    await r.fire();
    await r.answer("refused");
    assert.deepEqual(r.errors.at(-1), "s:1x1 refused");
    assert.equal(r.q.idle(), true);
  });

  test("a send that throws at once is reported like a failed request", async () => {
    const errors: string[] = [];
    let fire!: () => void;
    const q = createTerminalSendQueue({
      send: () => {
        throw new Error("no transport");
      },
      onError: (it, e) => errors.push(`${text(it)} ${String(e)}`),
      setTimer: (fn) => (fire = fn),
    });
    q.push({ kind: "input", session: "s", bytes: bytes("a") });
    fire();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(errors, ['s:"a" Error: no transport']);
    assert.equal(q.idle(), true);
  });

  test("an empty input is not sent (the center refuses an empty one)", async () => {
    const r = rig();
    r.input("s", "");
    assert.equal(r.timers.length, 0);
    assert.equal(r.q.idle(), true);
  });

  test("with the real timer: typed text arrives complete and in order while requests are slow", async () => {
    const got: string[] = [];
    let out = 0;
    let most = 0;
    const q = createTerminalSendQueue({
      send: async (it) => {
        most = Math.max(most, ++out);
        await new Promise((r) => setTimeout(r, 3));
        if (it.kind === "input") got.push(new TextDecoder().decode(it.bytes));
        out--;
      },
      onError: (_it, e) => assert.fail(String(e)),
    });
    const typed = "the quick brown fox";
    for (const ch of typed) {
      q.push({ kind: "input", session: "s", bytes: bytes(ch) });
      await new Promise((r) => setTimeout(r, 1));
    }
    while (!q.idle()) await new Promise((r) => setTimeout(r, 2));
    assert.equal(got.join(""), typed);
    assert.equal(most, 1, "never two requests at once");
    assert.ok(got.length < typed.length, "joined");
  });
});
