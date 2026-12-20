import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardHandle } from "../../src/runtime/guard.ts";
import type { AgentHandle } from "../../src/runtime/contract.ts";
import type { RuntimeEvent } from "../../src/runtime/events.ts";
import { dummyCapabilities } from "../../src/runtime/testing/index.ts";

function fake() {
  const q: RuntimeEvent[] = []; let wake: (() => void) | null = null;
  const push = (e: RuntimeEvent) => { q.push(e); wake?.(); };
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const h: AgentHandle = {
    capabilities: dummyCapabilities,
    events: (async function* () { while (true) { const e = q.shift(); if (e) { yield e; if (e.kind === "run_end") return; continue; } await new Promise<void>((r) => (wake = r)); } })(),
    async send() { push({ kind: "notice", level: "info", code: "early", text: "x" }); await gate; return { accepted: true, queued: false }; },
    async interrupt() {}, async setModel() {}, async setPermissionMode() {}, async close() {},
  };
  return { h, push, release };
}
describe("guard: events caused by send come after the receipt", () => {
  it("holds events while send is pending", async () => {
    const { h, release } = fake();
    const g = guardHandle(h, new AbortController().signal);
    const order: string[] = [];
    void (async () => { for await (const e of g.events) if (e.kind === "notice") order.push("event"); })();
    const p = g.send({ text: "a" }).then(() => order.push("receipt"));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, []);
    release(); await p; await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, ["receipt", "event"]);
    await g.close();
  });
  it("terminal is not held: held events then the end are delivered when aborted during send", async () => {
    const { h } = fake();
    const ac = new AbortController();
    const g = guardHandle(h, ac.signal);
    const kinds: string[] = [];
    const done = (async () => { for await (const e of g.events) kinds.push(e.kind); })();
    void g.send({ text: "a" }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await done;
    assert.equal(kinds.at(-1), "run_end");
  });
  it("a started that rejects or is malformed settles as ok:false", async () => {
    const { h, release } = fake();
    h.send = async () => ({ accepted: true, queued: false, started: Promise.reject(new Error("boom")) });
    const g = guardHandle(h, new AbortController().signal); release();
    const r = await g.send({ text: "a" });
    assert.ok(r.accepted && r.started);
    assert.equal((await r.started).ok, false);
    await g.close();
  });
});

describe("guard: held events are never overtaken", () => {
  it("keeps order for events arriving after the receipt but before the flush (10k, no starvation)", async () => {
    const { h, push, release } = fake();
    const g = guardHandle(h, new AbortController().signal, { maxBuffered: 100000 });
    const seen: string[] = [];
    void (async () => { for await (const e of g.events) if (e.kind === "notice") seen.push(e.code); })();
    const p = g.send({ text: "a" }); // pushes "early" while pending
    await new Promise((r) => setTimeout(r, 5));
    release(); await p;
    for (let i = 0; i < 10000; i++) push({ kind: "notice", level: "info", code: `n${i}`, text: "x" }); // right after the receipt
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(seen.length, 10001);
    assert.equal(seen[0], "early");
    for (let i = 0; i < 10000; i++) assert.equal(seen[i + 1], `n${i}`);
    await g.close();
  });
  it("a cancel of an ask queues behind held events; terminal flushes them first", async () => {
    const { h, push, release } = fake();
    const g = guardHandle(h, new AbortController().signal);
    const seen: string[] = [];
    const done = (async () => { for await (const e of g.events) seen.push(e.kind === "notice" ? e.code : e.kind); })();
    const p = g.send({ text: "a" });
    await new Promise((r) => setTimeout(r, 5));
    release(); await p;
    push({ kind: "ask_resolved", askId: "q", decision: "cancelled" } as RuntimeEvent);
    push({ kind: "run_end", result: { outcome: "ok" } } as RuntimeEvent);
    await done;
    assert.deepEqual(seen, ["early", "ask_resolved", "run_end"]);
  });
});
