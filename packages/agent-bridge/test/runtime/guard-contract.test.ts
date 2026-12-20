/** guard の肝を 1 か所ずつ守る test。壊れた時は hang・timeout でなく assert で fail する（within が assert で打ち切る）。 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AgentRuntimeError, MAX_BUFFERED_EVENTS, createRegistry, type AgentHandle, type RunEnd, type RuntimeEvent } from "../../src/runtime/index.ts";
import { baseRequest } from "../../src/runtime/testing/contract.ts";
import { dummyCapabilities, dummyManifest, misbehavingPlugin, testDeps, type Misbehavior } from "../../src/runtime/testing/dummies.ts";
import type { AgentPlugin } from "../../src/runtime/index.ts";

async function within<T>(ms: number, p: Promise<T>, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new assert.AssertionError({ message: `timed out: ${what}` })), ms); })]);
  } finally { clearTimeout(t); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const start = (kind: Misbehavior, over: Parameters<typeof baseRequest>[1] = {}, o: { count?: number; withEnd?: boolean } = {}, signal = new AbortController().signal) => {
  const { plugin, stats } = misbehavingPlugin("bad-" + kind, kind, o);
  const h = createRegistry([plugin]).create(plugin.manifest.id, testDeps()).start(baseRequest(plugin, { mode: "interactive", ...over }), signal);
  return { h, stats, plugin };
};
const collect = async (h: AgentHandle, ms = 1000) => within(ms, (async () => { const o: RuntimeEvent[] = []; for await (const e of h.events) o.push(e); return o; })(), "collect");
const ends = (a: RuntimeEvent[]) => a.filter((e): e is RunEnd => e.kind === "run_end");

describe("guard: terminal", () => {
  it("keeps exactly one terminal when the plugin emits two, and drops events after it", async () => {
    const plugin: AgentPlugin = { manifest: dummyManifest("twice", "cli"), create: () => ({ probe: async () => ({ available: true }), start: () => ({ capabilities: dummyCapabilities, setPermissionMode: async () => undefined,
      events: (async function* () { yield { kind: "run_end", result: { outcome: "ok" } } as RuntimeEvent; yield { kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "x" } } } as RuntimeEvent; yield { kind: "notice", level: "info", code: "late", text: "late" } as RuntimeEvent; })(),
      send: async () => ({ accepted: true, queued: false }), interrupt: async () => undefined, setModel: async () => undefined, close: async () => undefined }) }) };
    const h = createRegistry([plugin]).create("twice", testDeps()).start(baseRequest(plugin), new AbortController().signal);
    const a = await collect(h);
    assert.equal(a.length, 1);
    assert.equal(ends(a)[0].result.outcome, "ok");
  });
  it("plugin exception -> exactly one error terminal, after the earlier events", async () => {
    const { h } = start("throw", {}, { count: 2 });
    const a = await collect(h);
    assert.deepEqual(a.map((e) => e.kind), ["notice", "notice", "run_end"]);
    assert.equal(ends(a)[0].result.outcome, "error");
    assert.equal(ends(a)[0].result.error?.message, "plugin boom");
  });
  it("plugin stream ending without a terminal -> one error terminal", async () => {
    const { h } = start("burst", {}, { count: 1, withEnd: false });
    const a = await collect(h);
    assert.equal(ends(a).length, 1);
    assert.equal(ends(a)[0].result.error?.code, "crashed");
  });
  it("a signal already aborted at start -> cancelled terminal only, plugin closed once", async () => {
    const ac = new AbortController(); ac.abort();
    const { h, stats } = start("close-hang", { closeGraceMs: 20 }, {}, ac.signal);
    const a = await collect(h);
    assert.deepEqual(a.map((e) => e.kind), ["run_end"]);
    assert.equal(ends(a)[0].result.outcome, "cancelled");
    await within(500, h.close(), "close");
    assert.equal(stats.closes, 1);
  });
  it("unknown outcome is rejected as an error terminal", async () => {
    const plugin: AgentPlugin = { manifest: dummyManifest("oc", "cli"), create: () => ({ probe: async () => ({ available: true }), start: () => ({ capabilities: dummyCapabilities, setPermissionMode: async () => undefined,
      events: (async function* () { yield { kind: "run_end", result: { outcome: "weird" } } as unknown as RuntimeEvent; })(),
      send: async () => ({ accepted: true, queued: false }), interrupt: async () => undefined, setModel: async () => undefined, close: async () => undefined }) }) };
    const a = await collect(createRegistry([plugin]).create("oc", testDeps()).start(baseRequest(plugin), new AbortController().signal));
    assert.equal(ends(a)[0].result.outcome, "error");
    assert.match(ends(a)[0].result.error?.message ?? "", /unknown outcome/);
  });
});

describe("guard: send / modes", () => {
  it("send to a worker run is rejected with unsupported_mode and never reaches the plugin", async () => {
    const { h, stats } = start("burst", { mode: "worker" });
    await assert.rejects(h.send({ text: "x" }), { code: "unsupported_mode" });
    assert.equal(stats.sends, 0);
    await h.close();
  });
  it("send after the run ended -> run_closed", async () => {
    const { h, stats } = start("burst");
    await collect(h);
    await assert.rejects(h.send({ text: "x" }), { code: "run_closed" });
    assert.equal(stats.sends, 0);
  });
  it("mode without capability and resume without capability are rejected", () => {
    for (const [caps, req, code] of [
      [{ interactive: false }, { mode: "interactive" }, "unsupported_mode"],
      [{ worker: false }, { mode: "worker" }, "unsupported_mode"],
      [{ resume: false }, { resumeRef: "r" }, "invalid_request"],
    ] as const) {
      const { plugin } = misbehavingPlugin("capless", "burst");
      const p: AgentPlugin = { ...plugin, manifest: { ...plugin.manifest, capabilities: { ...plugin.manifest.capabilities, ...caps } } };
      const inst = createRegistry([p]).create("capless", testDeps());
      assert.throws(() => inst.start(baseRequest(p, req), new AbortController().signal), { code });
    }
  });
  it("unknown mode is rejected", () => {
    const { plugin } = misbehavingPlugin("um", "burst");
    const inst = createRegistry([plugin]).create("um", testDeps());
    assert.throws(() => inst.start(baseRequest(plugin, { mode: "weird" as never }), new AbortController().signal), { code: "invalid_request" });
  });
});

describe("guard: close", () => {
  it("plugin close is called exactly once however many times close / abort / end happen", async () => {
    const ac = new AbortController();
    const { h, stats } = start("burst", {}, {}, ac.signal);
    await collect(h);
    ac.abort();
    await Promise.all([h.close(), h.close(), h.close()]);
    await h.close();
    assert.equal(stats.closes, 1);
  });
  it("close that never returns: close() returns after closeGraceMs with one terminal, iterator.return() was called", async () => {
    const { h, stats } = start("close-hang", { closeGraceMs: 30 });
    const t0 = Date.now();
    await within(1000, h.close(), "close");
    assert.ok(Date.now() - t0 >= 25);
    const a = await collect(h);
    assert.deepEqual(a.map((e) => e.kind), ["run_end"]);
    assert.equal(ends(a)[0].result.outcome, "cancelled");
    assert.equal(stats.closes, 1);
    assert.equal(stats.iteratorReturns, 1);
  });
  it("breaking out of events closes the run (cancelled with a reason) and the plugin", async () => {
    const { h, stats } = start("slow", {}, { count: 50 });
    for await (const e of h.events) { assert.equal(e.kind, "notice"); break; }
    await within(500, sleep(20), "settle");
    assert.equal(stats.closes, 1);
    assert.equal(stats.iteratorReturns, 1);
    await assert.rejects(h.send({ text: "x" }), { code: "run_closed" });
  });
  it("a hung plugin leaves no timer: close with grace returns, process can exit (timer cleared)", async () => {
    const { h } = start("burst", { closeGraceMs: 60_000 });
    await within(500, h.close(), "close"); // plugin close は即返る → 60s の timer を待たない
  });
});

describe("guard: order and flow control", () => {
  it("burst: many events pile up in one read; none lost, order kept, one terminal last", async () => {
    const { h } = start("burst", {}, { count: 300 });
    await sleep(10);
    const a = await collect(h);
    assert.deepEqual(a.slice(0, -1).map((e) => (e as { text: string }).text), Array.from({ length: 300 }, (_, i) => String(i)));
    assert.equal(a.at(-1)?.kind, "run_end");
  });
  it("slow producer, fast reader: order kept", async () => {
    const { h } = start("slow", {}, { count: 10 });
    const a = await collect(h);
    assert.deepEqual(a.slice(0, -1).map((e) => (e as { text: string }).text), Array.from({ length: 10 }, (_, i) => String(i)));
  });
  it("slow reader: nothing lost", async () => {
    const { h } = start("burst", {}, { count: 40 });
    const seen: string[] = [];
    for await (const e of h.events) { if (e.kind === "notice") seen.push(e.text); await sleep(1); }
    assert.equal(seen.length, 40);
  });
  it("unread events stop the pull at the limit and resume when read; abort / close still work while stopped", async () => {
    const { h, stats } = start("burst", { closeGraceMs: 50 }, { count: 5000, withEnd: true }, undefined);
    await sleep(30);
    assert.ok(stats.pulled <= MAX_BUFFERED_EVENTS + 2, `pulled ${stats.pulled}`);
    assert.ok(stats.pulled >= MAX_BUFFERED_EVENTS, `pulled ${stats.pulled}`);
    const it = h.events[Symbol.asyncIterator]();
    for (let i = 0; i < 10; i++) await it.next();
    await sleep(20);
    assert.ok(stats.pulled >= MAX_BUFFERED_EVENTS + 10, "resumed after reading");
    assert.ok(stats.pulled <= MAX_BUFFERED_EVENTS + 12, "stops again");
    await within(500, h.close(), "close while paused");
    assert.equal(stats.closes, 1);
    let last: IteratorResult<RuntimeEvent>;
    let n = 0;
    do { last = await it.next(); n++; } while (!last.done && last.value.kind !== "run_end" && n < 5000);
    assert.equal((last as { value: RunEnd }).value.result.outcome, "cancelled");
  });
  it("abort while paused delivers the terminal", async () => {
    const ac = new AbortController();
    const { h } = start("burst", {}, { count: 5000 }, ac.signal);
    await sleep(20);
    ac.abort();
    const it = h.events[Symbol.asyncIterator]();
    let r = await it.next(); let n = 0;
    while (!r.done && r.value.kind !== "run_end" && n++ < 5000) r = await it.next();
    assert.equal((r as { value: RunEnd }).value.result.outcome, "cancelled");
  });
});

describe("guard: concurrent next / return", () => {
  it("concurrent next() calls all resolve, in order", async () => {
    const { h } = start("slow", {}, { count: 3 });
    const it = h.events[Symbol.asyncIterator]();
    const rs = await within(1000, Promise.all([it.next(), it.next(), it.next(), it.next(), it.next()]), "next x5");
    assert.deepEqual(rs.map((r) => r.done ? "done" : r.value.kind), ["notice", "notice", "notice", "run_end", "done"]);
  });
  it("pending next() calls are resolved by return()", async () => {
    const { h } = start("close-hang", { closeGraceMs: 30 });
    const it = h.events[Symbol.asyncIterator]();
    const p = [it.next(), it.next()];
    await sleep(5);
    await within(1000, it.return!(), "return");
    const rs = await within(1000, Promise.all(p), "pending");
    assert.equal(rs.length, 2);
    assert.ok(rs[1].done);
  });
});

describe("guard: terminal delivered once to concurrent readers", () => {
  it("abort + close at once with 3 pending next(): [run_end, done, done]", async () => {
    const ac = new AbortController();
    const { h } = start("close-hang", { closeGraceMs: 20 }, {}, ac.signal);
    const it = h.events[Symbol.asyncIterator]();
    const ps = [it.next(), it.next(), it.next()];
    ac.abort();
    void h.close();
    const rs = await within(1000, Promise.all(ps), "3 next");
    assert.deepEqual(rs.map((r) => (r.done ? "done" : r.value.kind)), ["run_end", "done", "done"]);
  });
  it("return() while next() is pending closes the run: send -> run_closed, plugin closed once", async () => {
    const { h, stats } = start("close-hang", { closeGraceMs: 20 });
    const it = h.events[Symbol.asyncIterator]();
    const p = it.next();
    await it.return!();
    await within(500, p, "pending next");
    await assert.rejects(h.send({ text: "x" }), { code: "run_closed" });
    assert.equal(stats.closes, 1);
  });
});

describe("error shapes", () => {
  const code = (c: string) => (e: unknown) => e instanceof AgentRuntimeError && e.code === c && e.cause instanceof Error;
  it("create / probe (sync and async) / send / interrupt exceptions become typed errors with cause", async () => {
    const mk = (k: Misbehavior) => { const { plugin } = misbehavingPlugin("e-" + k, k); return { plugin, reg: createRegistry([plugin]) }; };
    const c = mk("create-throw");
    assert.throws(() => c.reg.create(c.plugin.manifest.id, testDeps()), code("plugin_error"));
    for (const k of ["probe-throw", "probe-throw-sync"] as const) {
      const m = mk(k);
      await assert.rejects(m.reg.create(m.plugin.manifest.id, testDeps()).probe({ platform: "linux", env: {} }), code("plugin_error"));
    }
    const s = start("send-throw");
    await assert.rejects(s.h.send({ text: "x" }), code("plugin_error"));
    const i = start("interrupt-throw");
    await assert.rejects(i.h.interrupt(), code("plugin_error"));
  });
});

describe("guard: receipt and probe catalog", () => {
  const mk = (send: () => Promise<unknown>, probe: () => Promise<unknown> = async () => ({ available: true })): AgentPlugin => ({ manifest: dummyManifest("rc", "cli"), create: () => ({ probe: probe as never, start: () => ({ capabilities: dummyCapabilities, setPermissionMode: async () => undefined,
    events: (async function* () { await new Promise(() => undefined); })(), send: send as never, interrupt: async () => undefined, setModel: async () => undefined, close: async () => undefined }) }) });
  it("send returns a valid receipt as is, and an invalid shape is plugin_error", async () => {
    const good = mk(async () => ({ accepted: true, queued: true, ref: { uuid: "u" } }));
    const h = createRegistry([good]).create("rc", testDeps()).start(baseRequest(good, { mode: "interactive" }), new AbortController().signal);
    assert.deepEqual(await h.send({ text: "x" }), { accepted: true, queued: true, ref: { uuid: "u" } });
    await h.close();
    for (const bad of [undefined, { accepted: true }, { accepted: "yes", queued: false }, { accepted: false }]) {
      const p = mk(async () => bad);
      const h2 = createRegistry([p]).create("rc", testDeps()).start(baseRequest(p, { mode: "interactive" }), new AbortController().signal);
      await assert.rejects(h2.send({ text: "x" }), (e: unknown) => e instanceof AgentRuntimeError && e.code === "plugin_error");
      await h2.close();
    }
    const rej = mk(async () => ({ accepted: false, code: "timed_out", reason: "late" }));
    const h3 = createRegistry([rej]).create("rc", testDeps()).start(baseRequest(rej, { mode: "interactive" }), new AbortController().signal);
    assert.deepEqual(await h3.send({ text: "x" }), { accepted: false, code: "timed_out", reason: "late" });
    await h3.close();
  });
  it("probe catalog is validated: a valid one passes, an invalid one is dropped", async () => {
    const cat = { schemaVersion: 1, recommendedModelId: "a", models: [{ id: "a", label: "A", value: "a" }] };
    const p = mk(async () => ({ accepted: true, queued: false }), async () => ({ available: true, catalog: cat }));
    const r = await createRegistry([p]).create("rc", testDeps()).probe({ platform: "linux", env: {} });
    assert.deepEqual(r.available && r.catalog, cat);
    const q = mk(async () => ({ accepted: true, queued: false }), async () => ({ available: true, catalog: { schemaVersion: 1, models: [] } }));
    const r2 = await createRegistry([q]).create("rc", testDeps()).probe({ platform: "linux", env: {} });
    assert.equal(r2.available && r2.catalog, undefined);
  });
});
