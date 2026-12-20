/**
 * 送信の返事を待つ間の event（包みの溜め）。発言が相手を待っている間（印 send_wait）の event は溜めず、画面の文を止めない。
 * 決まりは docs/design/agent-plugins.md「発言と操作の順」。時間では待たず、返事は test が返す。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardHandle, type AgentHandle, type RuntimeEvent, type SendReceipt } from "../../src/runtime/index.ts";
import { dummyCapabilities } from "../../src/runtime/testing/index.ts";

const turns = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const note = (code: string): RuntimeEvent => ({ kind: "notice", level: "info", code, text: code });
const OK: SendReceipt = { accepted: true, queued: false };

function setup() {
  const queue: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (...es: RuntimeEvent[]) => { queue.push(...es); wake?.(); wake = null; };
  const replies: ((r: SendReceipt) => void)[] = [];
  const inner: AgentHandle = {
    capabilities: dummyCapabilities,
    events: (async function* () {
      while (true) {
        const e = queue.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    send: () => new Promise<SendReceipt>((r) => { replies.push(r); }),
    async interrupt() {}, async setModel() {}, async setPermissionMode() {},
    async close() { push({ kind: "run_end", result: { outcome: "cancelled" } }); },
  };
  const h = guardHandle(inner, new AbortController().signal);
  const log: string[] = [];
  void (async () => { for await (const e of h.events) log.push(e.kind === "notice" ? e.code : e.kind); })();
  /** 受け手は、返事の後に microtask を何回か挟んで発言を記録する（Center と同じ） */
  const send = (name: string) => h.send({ text: name }).then(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); log.push(`sent:${name}`); });
  return { h, push, replies, log, send };
}

describe("events while a send is pending", () => {
  it("flow while the send is waiting for the other side, and are held again once it is being written", async () => {
    const t = setup();
    const sent = t.send("a");
    await turns();
    t.push(note("before")); // まだ待ち始めていない: 今までどおり溜める
    await turns();
    assert.deepEqual(t.log, []);
    t.push({ kind: "send_wait", waiting: true }, note("text1"), note("text2"));
    await turns();
    assert.deepEqual(t.log, ["before", "text1", "text2"], "待つ間の event は、溜めた物の後ろに順のまま出る");
    t.push({ kind: "send_wait", waiting: false }, note("caused")); // 書いた後 = この発言が原因かもしれない
    await turns();
    assert.deepEqual(t.log, ["before", "text1", "text2"]);
    t.replies[0]!(OK);
    await sent;
    await turns();
    assert.deepEqual(t.log, ["before", "text1", "text2", "sent:a", "caused"]);
    await t.h.close();
  });

  it("the next send starting to wait does not let the events of the previous send overtake its record", async () => {
    const t = setup();
    const a = t.send("a"), b = t.send("b");
    await turns();
    t.push(note("caused by a"));
    t.replies[0]!(OK);
    t.push({ kind: "send_wait", waiting: true }); // b が待ち始める
    await a;
    await turns();
    assert.deepEqual(t.log, ["sent:a", "caused by a"]);
    t.push(note("text"));
    await turns();
    assert.deepEqual(t.log, ["sent:a", "caused by a", "text"]);
    t.push({ kind: "send_wait", waiting: false });
    t.replies[1]!(OK);
    await b;
    assert.equal(t.log.at(-1), "sent:b");
    await t.h.close();
  });

  it("an event arriving right after the receipt does not overtake the record of that message", async () => {
    const t = setup();
    const sent = t.send("a");
    await turns();
    t.replies[0]!(OK);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); // 返事と、受け手の記録の間
    t.push(note("caused"));
    await sent;
    await turns();
    assert.deepEqual(t.log, ["sent:a", "caused"]);
    await t.h.close();
  });

  it("an event after the receipt arrives without the clock moving (no timer delay)", async () => {
    const t = setup();
    const sent = t.send("a");
    await turns();
    const real = globalThis.setTimeout;
    const tick = () => new Promise<void>((r) => setImmediate(r));
    globalThis.setTimeout = ((() => 0) as unknown) as typeof setTimeout; // 時計が進まない
    try {
      t.replies[0]!(OK);
      await sent;
      t.push(note("later"));
      for (let i = 0; i < 5; i++) await tick();
      assert.deepEqual(t.log, ["sent:a", "later"]);
    } finally { globalThis.setTimeout = real; }
    await t.h.close();
  });

  it("the marks are not delivered to the host, and the terminal still comes while a send is waiting", async () => {
    const t = setup();
    void t.send("a").catch(() => undefined);
    await turns();
    t.push({ kind: "send_wait", waiting: true }, note("text"));
    await t.h.close();
    await turns();
    assert.deepEqual(t.log, ["text", "run_end"]);
  });
});
