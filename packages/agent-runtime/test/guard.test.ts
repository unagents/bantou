import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardHandle, wrapHooks, type AgentHandle, type RunEnd, type RuntimeEvent } from "../src/index.ts";

const ok: RunEnd = { kind: "run_end", result: { outcome: "ok" } };
const turn: RuntimeEvent = { kind: "turn_end", result: "success" };
const handle = (events: AsyncIterable<RuntimeEvent>, close: () => Promise<void> = async () => undefined): AgentHandle => ({
  events, send: async () => undefined, interrupt: async () => undefined, setModel: async () => undefined, close,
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
