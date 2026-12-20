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
