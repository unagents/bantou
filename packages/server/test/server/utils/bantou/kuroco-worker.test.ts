import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentDeps, type AgentHandle, type AgentInstance, type RunRequest, type RunResult, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { STOP_UNCONFIRMED, kurocoWorkerPlugin, kurocoWorkerRefusal, type KurocoWorkerChoice } from "../../../../server/utils/bantou/kuroco-worker";

const deps = {} as AgentDeps;
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] };
const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  mode: "worker", cwd: "/tmp", profileRef: "default", modelValue: "m1", env: {},
  permissionPolicy: { mode: "default", sandbox: false }, input: { text: "hello" }, ...over,
});

type Seen = { choice?: KurocoWorkerChoice; req?: RunRequest; signal?: AbortSignal; starts: number; closes: number; order: string[] };
/**
 * 共通 adapter の偽物。events を渡された列で流す。
 * never = 中止されても終端を出さずに待ち続ける。on-abort = 中止されたら cancelled の終端を出す。
 */
const fake = (events: RuntimeEvent[] | "never" | "on-abort", stopGraceMs?: number) => {
  const seen: Seen = { starts: 0, closes: 0, order: [] };
  const adapter = (choice: KurocoWorkerChoice): AgentInstance => {
    seen.choice = choice;
    return {
      probe: async () => ({ available: true }),
      start(r: RunRequest, signal: AbortSignal): AgentHandle {
        seen.starts++; seen.req = r; seen.signal = signal;
        return {
          capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
          events: (async function* (): AsyncGenerator<RuntimeEvent> {
            if (events === "never") { await new Promise<void>(() => {}); return; }
            if (events === "on-abort") {
              await new Promise<void>((res) => { if (signal.aborted) res(); else signal.addEventListener("abort", () => res(), { once: true }); });
              await new Promise<void>((res) => setTimeout(res, 15));
              seen.order.push("adapter-end");
              yield { kind: "run_end", result: { outcome: "cancelled" } };
              return;
            }
            for (const e of events) yield e;
          })(),
          send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "x" }),
          interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {},
          close: async () => { await new Promise<void>((res) => setTimeout(res, 5)); seen.closes++; seen.order.push("close"); },
        };
      },
    };
  };
  const plugin = kurocoWorkerPlugin({ id: "kuroco-fixture", label: "Kuroco fixture", choice: { agent: "fixture-agent", modelKey: "m1" }, catalog, adapter, resume: false, approval: false, ...(stopGraceMs !== undefined ? { stopGraceMs } : {}) });
  return { seen, plugin };
};
const collect = async (h: AgentHandle, order?: string[]): Promise<RuntimeEvent[]> => {
  const out: RuntimeEvent[] = [];
  for await (const e of h.events) { if (e.kind === "run_end") order?.push("run_end"); out.push(e); }
  return out;
};
const ok: RunResult = { outcome: "ok", providerSessionId: "s1", finalText: "done", structuredOutput: { a: 1 }, usage: { contextTokens: 10, contextWindow: 100 } };
const isTimedOut = (e: RuntimeEvent | undefined): boolean => e !== undefined && e.kind === "run_end" && e.result.timedOut === true && e.result.error?.code === "timed_out";

test("明示入力の選択と req.input を adapter へ渡し、結果をそのまま 1 回だけ返す。timeoutMs は渡さない", async () => {
  const { seen, plugin } = fake([{ kind: "run_end", result: ok }, { kind: "run_end", result: { outcome: "error" } }]);
  const h = plugin.create(deps).start(req({ timeoutMs: 60_000 }), new AbortController().signal);
  const evs = await collect(h);
  await h.close();
  await h.close();
  assert.deepEqual(seen.choice, { agent: "fixture-agent", modelKey: "m1" });
  assert.deepEqual(seen.req!.input, { text: "hello" });
  assert.equal("timeoutMs" in seen.req!, false);
  assert.equal(seen.req!.permissionPolicy.sandbox, false, "false は書き換えずに渡す");
  assert.deepEqual(evs, [{ kind: "run_end", result: ok }]);
  assert.equal(seen.closes, 1, "close は 2 回呼ばれても adapter へは 1 回");
});

test("sandbox: true は起動を断る（adapter を start しない）。対話も断る", async () => {
  const { seen, plugin } = fake([{ kind: "run_end", result: ok }]);
  const evs = await collect(plugin.create(deps).start(req({ permissionPolicy: { mode: "default", sandbox: true } }), new AbortController().signal));
  assert.equal(seen.starts, 0);
  assert.equal(evs.length, 1);
  const e = evs[0]!;
  assert.ok(e.kind === "run_end" && e.result.outcome === "error" && e.result.error?.code === "unsupported_platform");
  assert.ok(kurocoWorkerRefusal(req({ mode: "interactive" })));
  assert.equal(kurocoWorkerRefusal(req({ permissionPolicy: { mode: "default" } })), undefined, "未指定は断らない");
});

test("timeoutMs: 発火 → adapter を abort → adapter の終端 → close の完了、の後で timed_out の終端を 1 回だけ出す", async () => {
  const { seen, plugin } = fake("on-abort", 5_000);
  const h = plugin.create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal);
  const t0 = Date.now();
  const evs = await collect(h, seen.order);
  assert.ok(Date.now() - t0 >= 35);
  assert.ok(Date.now() - t0 < 2_000, "adapter が終われば猶予の満了を待たない");
  assert.equal(seen.signal!.aborted, true);
  assert.equal(evs.length, 1, "adapter の cancelled と重ねて出さない");
  assert.ok(isTimedOut(evs[0]));
  assert.deepEqual(seen.order, ["adapter-end", "close", "run_end"]);
  await h.close();
  assert.equal(seen.closes, 1);
});

test("timeoutMs: adapter が中止に応じない時は、猶予の後に close を済ませてから timed_out の終端を 1 回出す", async () => {
  const { seen, plugin } = fake("never", 30);
  const t0 = Date.now();
  const evs = await collect(plugin.create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal), seen.order);
  assert.ok(Date.now() - t0 >= 65, "timeoutMs + 猶予");
  assert.equal(seen.signal!.aborted, true);
  assert.equal(evs.length, 1);
  assert.ok(isTimedOut(evs[0]));
  assert.deepEqual(seen.order, ["close", "run_end"]);
});

test("時間内に終われば timer は残らず、後から発火しない", async () => {
  const { seen, plugin } = fake([{ kind: "run_end", result: ok }]);
  const h = plugin.create(deps).start(req({ timeoutMs: 30 }), new AbortController().signal);
  assert.deepEqual(await collect(h), [{ kind: "run_end", result: ok }]);
  await h.close();
  await new Promise<void>((res) => setTimeout(res, 60));
  assert.equal(seen.signal!.aborted, false);
});

test("呼び出し側の中止は adapter の signal へ伝わり、adapter の終端をそのまま返す", async () => {
  const { seen, plugin } = fake("on-abort");
  const ac = new AbortController();
  const h = plugin.create(deps).start(req(), ac.signal);
  assert.equal(seen.signal!.aborted, false);
  ac.abort();
  assert.equal(seen.signal!.aborted, true);
  assert.deepEqual(await collect(h), [{ kind: "run_end", result: { outcome: "cancelled" } }]);
});

test("registry に載る（manifest の検証を通る）。agent 名が空の選択は作れない", () => {
  const { plugin } = fake([]);
  const reg = createRegistry([plugin]);
  assert.deepEqual(reg.ids(), ["kuroco-fixture"]);
  assert.equal(reg.manifest("kuroco-fixture").capabilities.worker, true);
  assert.throws(() => kurocoWorkerPlugin({ id: "k", label: "k", choice: { agent: " " }, catalog, adapter: () => { throw new Error("x"); }, resume: false, approval: false }));
});

test("manifest の resume・approval は載せる側の明示入力をそのまま載せる（接合口は固定しない）", () => {
  const adapter = (): AgentInstance => { throw new Error("unused"); };
  const caps = (resume: boolean, approval: boolean) => kurocoWorkerPlugin({ id: "kuroco-fixture", label: "x", choice: { agent: "a" }, catalog, adapter, resume, approval }).manifest.capabilities;
  assert.deepEqual([caps(true, false).resume, caps(true, false).approval], [true, false]);
  assert.deepEqual([caps(false, true).resume, caps(false, true).approval], [false, true]);
});

test("終了未確認の印: 猶予の内に adapter が終わらなければ時間切れの終端に付ける。終われば付けない。adapter が付けた印は消さない", async () => {
  const a = fake("never", 30);
  const e1 = (await collect(a.plugin.create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal)))[0];
  assert.ok(e1 !== undefined && e1.kind === "run_end" && isTimedOut(e1) && e1.result.reason === STOP_UNCONFIRMED);
  const b = fake("on-abort", 5_000);
  const e2 = (await collect(b.plugin.create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal)))[0];
  assert.ok(e2 !== undefined && e2.kind === "run_end" && isTimedOut(e2) && e2.result.reason === undefined);
  const marked: RunResult = { outcome: "error", reason: STOP_UNCONFIRMED, error: { code: "provider_error", message: "終了未確認" } };
  const c = fake([{ kind: "run_end", result: marked }]);
  assert.deepEqual(await collect(c.plugin.create(deps).start(req({ timeoutMs: 60_000 }), new AbortController().signal)), [{ kind: "run_end", result: marked }]);
});
