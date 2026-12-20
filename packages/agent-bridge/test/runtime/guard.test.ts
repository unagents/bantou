import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dummyCapabilities } from "../../src/runtime/testing/dummies.ts";
import { guardHandle, wrapHooks, type AgentHandle, type RunEnd, type RuntimeEvent } from "../../src/runtime/index.ts";

const ok: RunEnd = { kind: "run_end", result: { outcome: "ok" } };
const turn: RuntimeEvent = { kind: "turn_end", result: "success" };
const handle = (events: AsyncIterable<RuntimeEvent>, close: () => Promise<void> = async () => undefined): AgentHandle => ({
  capabilities: dummyCapabilities, setPermissionMode: async () => undefined,
  events, send: async () => ({ accepted: true, queued: false }), interrupt: async () => undefined, setModel: async () => undefined, close,
});
const gen = (evs: RuntimeEvent[]) => (async function* () { yield* evs; })();
const collect = async (h: AgentHandle) => { const o: RuntimeEvent[] = []; for await (const e of h.events) o.push(e); return o; };
const sig = () => new AbortController().signal;
const end = (e: RuntimeEvent) => (e as RunEnd).result;

describe("guardHandle with a bad plugin", () => {
  it("synthesizes an error terminal when the stream ends without one", async () => {
    const a = await collect(guardHandle(handle(gen([turn])), sig()));
    assert.deepEqual(a.map((e) => e.kind), ["turn_end", "run_end"]);
    assert.equal(end(a[1]).outcome, "error");
    assert.equal(end(a[1]).error?.code, "crashed");
  });
  it("synthesizes an error terminal once when the plugin throws", async () => {
    const thrower = (async function* () { yield turn; throw new Error("boom"); })();
    const a = await collect(guardHandle(handle(thrower), sig()));
    assert.deepEqual(a.map((e) => e.kind), ["turn_end", "run_end"]);
    assert.equal(end(a[1]).error?.message, "boom");
  });
  it("drops events after the terminal and a second terminal", async () => {
    const a = await collect(guardHandle(handle(gen([ok, ok, { kind: "notice", level: "info", code: "x", text: "late" }])), sig()));
    assert.equal(a.length, 1);
  });
  it("abort and close at the same time still give one terminal; close called once", async () => {
    let closes = 0;
    const never = (async function* () { await new Promise(() => undefined); yield turn; })();
    const ac = new AbortController();
    const h = guardHandle(handle(never, async () => { closes++; }), ac.signal);
    ac.abort();
    await Promise.all([h.close(), h.close()]);
    const a = await collect(h);
    assert.equal(a.filter((e) => e.kind === "run_end").length, 1);
    assert.equal(end(a[0]).outcome, "cancelled");
    assert.equal(closes, 1);
  });
  it("a slow reader loses nothing and sees the order kept", async () => {
    const evs: RuntimeEvent[] = Array.from({ length: 200 }, (_, i) => ({ kind: "notice", level: "info", code: "n", text: String(i) }));
    const h = guardHandle(handle(gen([...evs, ok])), sig());
    const seen: string[] = [];
    for await (const e of h.events) { if (e.kind === "notice") seen.push(e.text); if (seen.length % 50 === 0) await new Promise((r) => setTimeout(r, 2)); }
    assert.deepEqual(seen, evs.map((e) => (e as { text: string }).text));
  });
  it("structuredOutput survives only when valid against outputSchema", async () => {
    const schema = { type: "object", required: ["a"], properties: { a: { type: "string" } } };
    const mk = (so: unknown, s?: Record<string, unknown>) => collect(guardHandle(handle(gen([{ kind: "run_end", result: { outcome: "ok", structuredOutput: so } }])), sig(), { outputSchema: s }));
    assert.deepEqual(end((await mk({ a: "x" }, schema))[0]).structuredOutput, { a: "x" });
    const bad = end((await mk({ a: 1 }, schema))[0]);
    assert.equal(bad.structuredOutput, undefined);
    assert.equal(bad.outcome, "error");
    assert.equal(bad.error?.code, "output_invalid");
    assert.equal(end((await mk({ a: "x" }))[0]).structuredOutput, undefined);
  });
});

describe("onExit ordering", () => {
  const run = async (spawn: boolean, plugin: (hooks: ReturnType<typeof wrapHooks>["hooks"]) => RuntimeEvent[]) => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onSpawn: () => log.push("spawn"), onExit: () => log.push("exit") });
    if (spawn) hooks.onSpawn!({ pid: 9, pgid: 9 });
    const h = guardHandle(handle(gen(plugin(hooks))), sig(), { process: state });
    for await (const e of h.events) log.push(e.kind);
    return log;
  };
  it("plugin calls onExit then ends: exit once, before run_end", async () => {
    const log = await run(true, (h) => { h.onExit!(); h.onExit!(); return [ok]; });
    assert.deepEqual(log, ["spawn", "exit", "run_end"]);
  });
  it("plugin forgets onExit: the guard fires it synchronously before run_end", async () => {
    assert.deepEqual(await run(true, () => [turn, ok]), ["spawn", "turn_end", "exit", "run_end"]);
  });
  it("no process, no onExit", async () => {
    assert.deepEqual(await run(false, () => [ok]), ["run_end"]);
  });
  it("close before the plugin ends: exit before the cancelled terminal", async () => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onExit: () => log.push("exit") });
    hooks.onSpawn!({ pid: 1, pgid: 1 });
    const h = guardHandle(handle((async function* () { await new Promise(() => undefined); yield turn; })()), sig(), { process: state });
    await h.close();
    for await (const e of h.events) log.push(e.kind);
    assert.deepEqual(log, ["exit", "run_end"]);
  });
});

describe("respawn (interactive)", () => {
  it("each child gets onSpawn, onExit before the next onSpawn, last exit before run_end; same pid dedups", async () => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onSpawn: (p) => log.push(`spawn${p.pid}`), onExit: () => log.push("exit") });
    hooks.onSpawn!({ pid: 1, pgid: 1 }); hooks.onSpawn!({ pid: 1, pgid: 1 });
    hooks.onExit!();
    hooks.onSpawn!({ pid: 2, pgid: 2 });
    hooks.onSpawn!({ pid: 3, pgid: 3 }); // exit を呼ばない起こし直し: 包みが先に exit を届ける
    const h = guardHandle(handle(gen([turn, ok])), sig(), { process: state });
    for await (const e of h.events) log.push(e.kind);
    hooks.onSpawn!({ pid: 4, pgid: 4 });
    assert.deepEqual(log, ["spawn1", "exit", "spawn2", "exit", "spawn3", "turn_end", "exit", "run_end"]);
  });
  it("a late pid-less onExit of an old child does not erase the new child; the new child's own exit still arrives", () => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onSpawn: (p) => log.push(`spawn${p.pid}`), onExit: () => log.push("exit") });
    hooks.onSpawn!({ pid: 1, pgid: 1 }); hooks.onSpawn!({ pid: 2, pgid: 2 });
    hooks.onExit!(); // 旧い子（1）の遅れた知らせ
    assert.equal(state.live, 2);
    hooks.onExit!(2); // 新しい子の本当の終わり
    assert.deepEqual(log, ["spawn1", "exit", "spawn2", "exit"]);
    assert.equal(state.live, null);
  });
  it("onExit(pid) of an old child is dropped; the current child's pid exits once", () => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onSpawn: (p) => log.push(`spawn${p.pid}`), onExit: () => log.push("exit") });
    hooks.onSpawn!({ pid: 1, pgid: 1 }); hooks.onSpawn!({ pid: 2, pgid: 2 });
    hooks.onExit!(1);
    assert.equal(state.live, 2);
    hooks.onExit!(2); hooks.onExit!(2);
    assert.deepEqual(log, ["spawn1", "exit", "spawn2", "exit"]);
  });
  it("worker: one spawn and one exit", () => {
    const log: string[] = [];
    const { hooks } = wrapHooks({ onSpawn: (p) => log.push(`spawn${p.pid}`), onExit: () => log.push("exit") }, undefined, "worker");
    hooks.onSpawn!({ pid: 1, pgid: 1 }); hooks.onSpawn!({ pid: 2, pgid: 2 }); hooks.onExit!(); hooks.onExit!();
    assert.deepEqual(log, ["spawn1", "exit"]);
  });
});

describe("abort listener and close timer are cleaned up", () => {
  it("removes the abort listener once the run has ended", async () => {
    const ac = new AbortController();
    const calls: string[] = [];
    const orig = ac.signal.removeEventListener.bind(ac.signal);
    (ac.signal as { removeEventListener: unknown }).removeEventListener = (t: string, ...rest: unknown[]) => { calls.push(t); return (orig as (...a: unknown[]) => void)(t, ...rest); };
    await collect(guardHandle(handle(gen([ok])), ac.signal));
    assert.ok(calls.includes("abort"), "removeEventListener('abort') was called");
  });
  it("clears the close grace timer (asserts, does not hang)", async () => {
    const made: unknown[] = [];
    const cleared: unknown[] = [];
    const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { const t = realSet(fn, ms, ...a); if (ms === 777_000) made.push(t); return t; }) as typeof setTimeout;
    globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => { cleared.push(t); return realClear(t); }) as typeof clearTimeout;
    let leftover: ReturnType<typeof realSet> | undefined;
    try {
      const h = guardHandle(handle(gen([ok])), sig(), { closeGraceMs: 777_000 });
      await collect(h);
      await h.close();
      assert.equal(made.length, 1, "one grace timer was made");
      assert.ok(cleared.includes(made[0]), "the grace timer was cleared");
    } finally {
      globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear;
      for (const t of made) { leftover = t as ReturnType<typeof realSet>; realClear(leftover); } // 失敗した時に test process を止めない
    }
  });
});

describe("output and abort reasons", () => {
  const schema = { type: "object", properties: { a: { type: "string" } } };
  it("ok without structuredOutput under an outputSchema is output_invalid, keeping the other fields", async () => {
    const r = end((await collect(guardHandle(handle(gen([{ kind: "run_end", result: { outcome: "ok", finalText: "t", providerSessionId: "s", usage: { contextTokens: 1, contextWindow: 2 }, durationMs: 7 } }])), sig(), { outputSchema: schema })))[0]);
    assert.equal(r.outcome, "error");
    assert.equal(r.error?.code, "output_invalid");
    assert.equal(r.finalText, "t");
    assert.equal(r.providerSessionId, "s");
    assert.deepEqual(r.usage, { contextTokens: 1, contextWindow: 2 });
    assert.equal(r.durationMs, 7);
  });
  it("invalid structuredOutput keeps finalText / providerSessionId / usage / durationMs", async () => {
    const r = end((await collect(guardHandle(handle(gen([{ kind: "run_end", result: { outcome: "ok", structuredOutput: { a: 1 }, finalText: "t", providerSessionId: "s", durationMs: 7 } }])), sig(), { outputSchema: schema })))[0]);
    assert.equal(r.error?.code, "output_invalid");
    assert.equal(r.finalText, "t");
    assert.equal(r.providerSessionId, "s");
    assert.equal(r.durationMs, 7);
  });
  it("no outputSchema: ok without structuredOutput stays ok", async () => {
    assert.equal(end((await collect(guardHandle(handle(gen([ok])), sig())))[0]).outcome, "ok");
  });
  const abortWith = async (reason?: unknown) => {
    const ac = new AbortController();
    const h = guardHandle(handle((async function* () { await new Promise(() => undefined); yield turn; })()), ac.signal);
    if (reason === undefined) ac.abort(); else ac.abort(reason);
    return end((await collect(h))[0]).reason;
  };
  it("abort reason: Error message, string as is, truncated, default 'aborted'", async () => {
    assert.equal(await abortWith(new Error("user pressed stop")), "user pressed stop");
    assert.equal(await abortWith("timeout 5s"), "timeout 5s");
    assert.equal((await abortWith("x".repeat(1000)))?.length, 200);
    assert.equal(await abortWith(), "aborted");
    assert.equal(await abortWith(42), "aborted");
  });
});

describe("hooks after the terminal", () => {
  it("onSpawn / onExit after the terminal are not forwarded to the host; onSpawn is logged", async () => {
    const log: string[] = [];
    const warns: string[] = [];
    const logger = { debug() {}, info() {}, warn: (m: string) => { warns.push(m); }, error() {} };
    const { hooks, state } = wrapHooks({ onSpawn: () => log.push("spawn"), onExit: () => log.push("exit") }, logger);
    const h = guardHandle(handle(gen([ok])), sig(), { process: state });
    await collect(h);
    hooks.onSpawn!({ pid: 1, pgid: 1 });
    hooks.onExit!();
    state.fireExit();
    assert.deepEqual(log, []);
    assert.equal(warns.length, 1);
  });
});

describe("send timeout", () => {
  it("a send that never returns fails as timed_out (not retried); later sends proceed; held events flow; a late result is not returned twice", async () => {
    let calls = 0;
    let releaseFirst: (v: { accepted: true; queued: boolean }) => void = () => undefined;
    const pending = new Promise<{ accepted: true; queued: boolean }>((r) => { releaseFirst = r; });
    let push: (e: RuntimeEvent) => void = () => undefined;
    const events = (async function* () {
      while (true) { const e = await new Promise<RuntimeEvent>((r) => { push = r; }); yield e; if (e.kind === "run_end") return; }
    })();
    const inner: AgentHandle = { ...handle(events), send: async () => (++calls === 1 ? pending : { accepted: true as const, queued: false }) };
    const h = guardHandle(inner, sig(), { sendTimeoutMs: 30 });
    const it = h.events[Symbol.asyncIterator]();
    const first = h.send({ text: "a" });
    await new Promise((r) => setTimeout(r, 0));
    push(turn); // 送信中の event は溜まる
    const r1 = await first;
    assert.equal(r1.accepted, false);
    assert.equal(r1.accepted === false && r1.code, "timed_out");
    assert.equal((await it.next()).value?.kind, "turn_end"); // 溜めた event は流れる
    const r2 = await h.send({ text: "b" });
    assert.equal(r2.accepted, true);
    assert.equal(calls, 2, "自動で送り直さない");
    releaseFirst({ accepted: true, queued: false }); // 遅れた結末は何も起こさない
    await h.close();
  });
});
