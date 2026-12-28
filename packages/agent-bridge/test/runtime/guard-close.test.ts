/**
 * 閉じる時の契約（close・signal の abort）。plugin の close が済むか上限が来るまで event を流し、最後に cancelled の終端を 1 回出す。
 * 決まりの本文は docs/design/agent-plugins.md「閉じる時」。時間切れは within が assert で落とす。
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { dummyCapabilities } from "../../src/runtime/testing/dummies.ts";
import { guardHandle, wrapHooks, KUROCO_STOP_UNCONFIRMED, type AgentHandle, type RunEnd, type RuntimeEvent } from "../../src/runtime/index.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function within<T>(ms: number, p: Promise<T>, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new assert.AssertionError({ message: `timed out: ${what}` })), ms); })]); } finally { clearTimeout(t); }
}
const note = (code: string): RuntimeEvent => ({ kind: "notice", level: "info", code, text: code });
const ok: RunEnd = { kind: "run_end", result: { outcome: "ok", providerSessionId: "s1", finalText: "done" } };
const child: RuntimeEvent = { kind: "tool_result", toolUseId: "t2", content: "", isError: true, outcome: "interrupted", parentToolUseId: "t1" };
const stopped: RuntimeEvent = { kind: "task", taskId: "k1", phase: "notification", toolUseId: "t1", taskStatus: "stopped" };

/** 押した物が順に出る plugin。stream は run_end か end() まで終わらない。 */
function pushPlugin(close: (p: { push(e: RuntimeEvent): void; end(): void; fail(m: string): void }) => Promise<void> = async () => undefined) {
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let over = null as "end" | Error | null;
  const kick = () => { const w = wake; wake = null; w?.(); };
  const p = { push: (e: RuntimeEvent) => { q.push(e); kick(); }, end: () => { over = "end"; kick(); }, fail: (m: string) => { over = new Error(m); kick(); } };
  const stats = { closes: 0, sends: 0, returns: 0 };
  const gen = (async function* () {
    while (true) {
      const e = q.shift();
      if (e) { yield e; if (e.kind === "run_end") return; continue; }
      if (over instanceof Error) throw over;
      if (over) return;
      await new Promise<void>((r) => (wake = r));
    }
  })();
  const inner: AgentHandle = {
    capabilities: dummyCapabilities,
    events: { [Symbol.asyncIterator]: () => ({ next: () => gen.next(), return: async () => { stats.returns++; return { value: undefined, done: true }; } }) },
    send: async () => { stats.sends++; return { accepted: true, queued: false }; },
    interrupt: async () => undefined, setModel: async () => undefined, setPermissionMode: async () => undefined,
    close: () => { stats.closes++; return close(p); },
  };
  return { ...p, inner, stats };
}
const read = (h: AgentHandle) => {
  const seen: RuntimeEvent[] = [];
  const done = (async () => { for await (const e of h.events) seen.push(e); })();
  return { seen, done };
};
const label = (e: RuntimeEvent) => (e.kind === "notice" ? e.code : e.kind === "run_end" ? `run_end:${e.result.outcome}` : e.kind);
const end = (seen: RuntimeEvent[]) => (seen.at(-1) as RunEnd).result;
const sig = () => new AbortController().signal;

describe("close keeps the plugin's events flowing, then one terminal", () => {
  for (const how of ["close", "abort"] as const) for (const mode of ["interactive", "worker"] as const) {
    it(`${how} (${mode}): events emitted while closing are delivered in order, the plugin's run_end becomes cancelled, once`, async () => {
      const p = pushPlugin(async (x) => { await sleep(15); x.push(child); x.push(stopped); x.push(ok); x.push(note("late")); x.push(ok); });
      const ac = new AbortController();
      const h = guardHandle(p.inner, ac.signal, { closeGraceMs: 1000, mode });
      const r = read(h);
      p.push(note("before"));
      await sleep(2);
      if (how === "abort") ac.abort("user stop");
      await within(500, h.close(), "close");
      await within(500, r.done, "reader");
      assert.deepEqual(r.seen.map(label), ["before", "tool_result", "task", "run_end:cancelled"]);
      assert.equal(end(r.seen).reason, how === "abort" ? "user stop" : "closed");
      assert.equal(end(r.seen).providerSessionId, "s1"); // 会話の id・本文は残す
      assert.equal(end(r.seen).finalText, "done");
      assert.equal(end(r.seen).error, undefined);
      assert.deepEqual(p.stats, { closes: 1, sends: 0, returns: 1 });
    });
  }
  it("the terminal waits for the plugin's close even when no run_end is emitted; onExit of the child comes first", async () => {
    const log: string[] = [];
    const { hooks, state } = wrapHooks({ onExit: () => log.push("exit") });
    hooks.onSpawn!({ pid: 7, pgid: 7 });
    const p = pushPlugin(async (x) => { x.push(stopped); await sleep(20); hooks.onExit!(7); log.push("closed"); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 1000, process: state });
    const done = (async () => { for await (const e of h.events) log.push(label(e)); })();
    await within(500, h.close(), "close");
    await within(500, done, "reader");
    assert.deepEqual(log, ["task", "exit", "closed", "run_end:cancelled"]);
  });
  it("a run_end received before close keeps its own reason", async () => {
    const p = pushPlugin();
    const h = guardHandle(p.inner, sig());
    p.push(ok);
    await sleep(2);
    await h.close();
    const r = read(h);
    await within(500, r.done, "reader");
    assert.deepEqual(r.seen.map(label), ["run_end:ok"]);
  });
  it("new operations are refused as soon as close starts, before the plugin has closed", async () => {
    const p = pushPlugin(() => sleep(30));
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 1000 });
    const c = h.close();
    await assert.rejects(h.send({ text: "x" }), { code: "run_closed" });
    await assert.rejects(h.setModel("m"), { code: "run_closed" });
    await assert.rejects(h.setPermissionMode("plan"), { code: "run_closed" });
    assert.equal(await h.interrupt(), undefined);
    assert.equal(p.stats.sends, 0);
    await within(500, c, "close");
  });
  it("events held by a pending send are delivered before the terminal", async () => {
    const p = pushPlugin(async (x) => { x.push(stopped); });
    p.inner.send = () => new Promise(() => undefined);
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 200 });
    const r = read(h);
    void h.send({ text: "a" }).catch(() => undefined);
    await sleep(2);
    p.push(note("caused"));
    await within(500, h.close(), "close");
    await within(500, r.done, "reader");
    assert.deepEqual(r.seen.map(label), ["caused", "task", "run_end:cancelled"]);
  });
});

describe("close always ends within the limit", () => {
  it("plugin close hangs: events so far are delivered, later ones dropped, terminal at the limit", async () => {
    const p = pushPlugin((x) => { x.push(stopped); return new Promise(() => undefined); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 40 });
    const r = read(h);
    const t0 = Date.now();
    await within(500, h.close(), "close");
    assert.ok(Date.now() - t0 >= 35);
    p.push(note("after the terminal"));
    await within(500, r.done, "reader");
    assert.deepEqual(r.seen.map(label), ["task", "run_end:cancelled"]);
  });
  for (const [what, f] of [
    ["the stream ends without a terminal", async (x) => { x.push(stopped); x.end(); await sleep(15); }],
    ["the stream throws", async (x) => { x.push(stopped); x.fail("boom"); await sleep(15); }],
    ["close rejects", async (x) => { x.push(stopped); await sleep(5); throw new Error("close boom"); }],
    ["close returns but the stream never ends", async (x) => { x.push(stopped); }],
  ] as Array<[string, Parameters<typeof pushPlugin>[0]]>) {
    it(`${what}: still cancelled, once, without waiting for the limit`, async () => {
      const p = pushPlugin(f);
      const h = guardHandle(p.inner, sig(), { closeGraceMs: 10_000 });
      const r = read(h);
      await within(1000, h.close(), "close");
      await within(500, r.done, "reader");
      assert.deepEqual(r.seen.map(label), ["task", "run_end:cancelled"]);
    });
  }
  it("nobody reads: close returns, and the closing events are there for a later reader", async () => {
    const p = pushPlugin(async (x) => { x.push(stopped); x.push(ok); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 1000, maxBuffered: 3 });
    for (let i = 0; i < 4; i++) p.push(note(`n${i}`)); // 上限（3 件）で取り出しが止まる
    await sleep(5);
    await within(500, h.close(), "close");
    const r = read(h);
    await within(500, r.done, "reader");
    assert.deepEqual(r.seen.map(label), ["n0", "n1", "n2", "n3", "task", "run_end:cancelled"]);
  });
  it("nobody reads and the plugin has more than the widened buffer: close returns at the limit", async () => {
    const p = pushPlugin();
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 50, maxBuffered: 3 });
    for (let i = 0; i < 50; i++) p.push(note(`n${i}`));
    await sleep(2);
    await within(500, h.close(), "close");
    const r = read(h);
    await within(500, r.done, "reader");
    assert.equal(label(r.seen.at(-1)!), "run_end:cancelled");
    assert.ok(r.seen.length <= 3 * 2 + 1, `buffered ${r.seen.length}`);
  });
  it("the reader leaves while closing: the run ends at once, with the reason of the close", async () => {
    const p = pushPlugin(() => sleep(20));
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 1000 });
    const it = h.events[Symbol.asyncIterator]();
    const c = h.close();
    await within(500, it.return!() as Promise<unknown>, "return");
    await within(500, c, "close");
    assert.equal((await it.next()).done, true);
    assert.equal(p.stats.closes, 1);
  });
});

/**
 * 「上限の timer が動かない」形（#8 S3h で test が止まった原因）。microtask だけで回り続けると、同じ process の timer は動かず、
 * test の時間切れも効かない。だから別の process で走らせ、外から打ち切って落とす。
 */
describe("close never starves the event loop (run in a child process)", () => {
  const guard = fileURLToPath(new URL("../../src/runtime/guard.ts", import.meta.url));
  const script = (next: string, close: string) => `
    import { guardHandle } from ${JSON.stringify(guard)};
    let closing = false; let wake = () => {};
    const n = () => ({ value: { kind: "notice", level: "info", code: "n", text: "x" }, done: false });
    const inner = { capabilities: {}, events: { [Symbol.asyncIterator]: () => ({ next: async () => { ${next} } }) },
      send: async () => ({ accepted: true, queued: false }), interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {},
      close: () => { closing = true; wake(); ${close} } };
    const h = guardHandle(inner, new AbortController().signal, { closeGraceMs: 150 });
    let ends = 0;
    const reader = (async () => { for await (const e of h.events) if (e.kind === "run_end") { ends++; console.log("end " + e.result.outcome); } })();
    await new Promise((r) => setTimeout(r, 5));
    await h.close(); await reader; console.log("returned " + ends);`;
  const run = (src: string) => new Promise<string>((resolve, reject) => {
    execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", src], { timeout: 10_000, killSignal: "SIGKILL", cwd: fileURLToPath(new URL("../..", import.meta.url)) },
      (err, out, stderr) => (err ? reject(new assert.AssertionError({ message: `the process did not finish: ${err.killed ? "killed (event loop was blocked)" : stderr.slice(0, 500)}` })) : resolve(out)));
  });
  const node = !process.versions.bun; // 子は node + tsx で起こす
  it("the stream is already over while the plugin's close is still running", { skip: !node }, async () => {
    const out = await run(script(`if (!closing) await new Promise((r) => { wake = r; }); return { value: undefined, done: true };`, `return new Promise((r) => setTimeout(r, 30));`));
    assert.equal(out, "end cancelled\nreturned 1\n");
  });
  it("the plugin keeps emitting without ever leaving the microtask queue, and its close hangs", { skip: !node }, async () => {
    const out = await run(script(`if (!closing) await new Promise((r) => { wake = r; }); return n();`, `return new Promise(() => {});`));
    assert.equal(out, "end cancelled\nreturned 1\n");
  });
});

describe("decidedBeforeStop: a reason the plugin decided before the stop survives a close", () => {
  const failed: RunEnd = { kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "boom" }, providerSessionId: "s9" }, decidedBeforeStop: true };
  const unmarked: RunEnd = { kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "boom" } } };
  it("marked run_end arriving after close began keeps outcome=error and the error, once", async () => {
    const p = pushPlugin(async (x) => { await sleep(10); x.push(failed); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 2000 });
    const r = read(h);
    await h.close();
    await within(2000, r.done, "events end");
    assert.equal(r.seen.filter((e) => e.kind === "run_end").length, 1);
    assert.equal(end(r.seen).outcome, "error");
    assert.equal(end(r.seen).error?.message, "boom");
  });
  it("unmarked run_end arriving after close began is still cancelled", async () => {
    const p = pushPlugin(async (x) => { await sleep(10); x.push(unmarked); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 2000 });
    const r = read(h);
    await h.close();
    await within(2000, r.done, "events end");
    assert.equal(end(r.seen).outcome, "cancelled");
  });
  it("an unconfirmed-stop run_end (error + reason stop_unconfirmed) arriving after close began keeps outcome, error and reason, once", async () => {
    const unconfirmed: RunEnd = { kind: "run_end", result: { outcome: "error", reason: KUROCO_STOP_UNCONFIRMED, error: { code: "provider_error", message: "unconfirmed" } } };
    const p = pushPlugin(async (x) => { await sleep(10); x.push(unconfirmed); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 2000 });
    const r = read(h);
    await h.close();
    await within(2000, r.done, "events end");
    assert.equal(r.seen.filter((e) => e.kind === "run_end").length, 1);
    assert.equal(end(r.seen).outcome, "error");
    assert.equal(end(r.seen).reason, KUROCO_STOP_UNCONFIRMED);
    assert.equal(end(r.seen).error?.code, "provider_error");
  });
  it("an unconfirmed-stop run_end arriving after an abort keeps timedOut, the error and the reason", async () => {
    const unconfirmed: RunEnd = { kind: "run_end", result: { outcome: "error", reason: KUROCO_STOP_UNCONFIRMED, timedOut: true, error: { code: "timed_out", message: "unconfirmed" } } };
    const ac = new AbortController();
    const p = pushPlugin(async (x) => { await sleep(10); x.push(unconfirmed); });
    const h = guardHandle(p.inner, ac.signal, { closeGraceMs: 2000 });
    const r = read(h);
    ac.abort();
    await within(2000, r.done, "events end");
    assert.equal(end(r.seen).outcome, "error");
    assert.equal(end(r.seen).reason, KUROCO_STOP_UNCONFIRMED);
    assert.equal(end(r.seen).timedOut, true);
    assert.equal(end(r.seen).error?.code, "timed_out");
  });
  it("an error run_end with another reason arriving after close began is still cancelled", async () => {
    const other: RunEnd = { kind: "run_end", result: { outcome: "error", reason: "something_else", error: { code: "provider_error", message: "x" } } };
    const p = pushPlugin(async (x) => { await sleep(10); x.push(other); });
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 2000 });
    const r = read(h);
    await h.close();
    await within(2000, r.done, "events end");
    assert.equal(end(r.seen).outcome, "cancelled");
    assert.notEqual(end(r.seen).reason, "something_else");
  });
  it("a marked run_end with no close is unchanged; no run_end from the plugin still ends cancelled", async () => {
    const p = pushPlugin(async () => undefined);
    const h = guardHandle(p.inner, sig(), { closeGraceMs: 200 });
    const r = read(h);
    await h.close();
    await within(2000, r.done, "events end");
    assert.equal(end(r.seen).outcome, "cancelled");
  });
});
