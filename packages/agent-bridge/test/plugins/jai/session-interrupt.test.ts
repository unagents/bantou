/**
 * 許可の問いの途中の interrupt（session.ts）。偽の driver で、子へ書く順と画面の問い（decide の signal）を見る。
 * - 子へは interrupt を先に送り、deny cancelled は interrupt の答えの後（先に deny を返すと、子は問いを denied で閉じて run を普通に終える）。
 * - 画面の問いは interrupt の答えを待たずに閉じる（子が答えない時に最大 30 秒開いたままにしない）。
 * - 閉じるのは interrupt を呼んだ時に開いていた問いだけ（答えを待つ間に始まった次の run の問いは閉じない）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJaiSession, type JaiApprovalAnswer } from "../../../src/plugins/jai/session.ts";
import type { JaiSdkDriver, JaiSdkDriverOptions, JaiSdkResult } from "../../../src/plugins/jai/sdk-driver.ts";
import type { JaiEvent } from "../../../src/plugins/jai/sdk-types.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

function harness() {
  /** 子へ書いた物と、画面の問いが閉じた事の順。 */
  const log: string[] = [];
  let opts!: JaiSdkDriverOptions;
  const interrupts: ((r: JaiSdkResult) => void)[] = [];
  const driver: JaiSdkDriver = {
    pid: 4242, exited: null, writable: true,
    start: async () => ({ ok: true, sessionId: "s-1" }),
    input: () => true,
    // 答えは test が決める（答えない子 = 時間切れまで待つ）
    interrupt: () => { log.push("interrupt"); return new Promise<JaiSdkResult>((r) => interrupts.push(r)); },
    setModel: async () => ({ ok: true }),
    permit: (id, r) => { log.push(`permit ${id} ${r.behavior}${r.behavior === "deny" ? ` ${r.message}` : ""}`); return true; },
    stop: async () => ({ code: 0, signal: null }),
    descendants: () => [],
  };
  const signals = new Map<string, AbortSignal>();
  const answers = new Map<string, (a: JaiApprovalAnswer) => void>();
  const s = createJaiSession({
    inputIdPrefix: "u-",
    command: "x", args: [], cwd: "/", env: {}, plan: () => ({ options: {} as never }),
    emit: () => {},
    decide: (ask, signal) => new Promise<JaiApprovalAnswer>((resolve) => {
      signals.set(ask.toolUseId, signal);
      answers.set(ask.toolUseId, resolve);
      signal.addEventListener("abort", () => { log.push(`screen closed ${ask.toolUseId}`); resolve({ decision: "deny", reason: "cancelled" }); }, { once: true });
    }),
    driverFactory: (o) => { opts = o; return driver; },
  });
  let seq = 0;
  const ev = (runId: string, e: Record<string, unknown>) => opts.onEvent!({ runId, seq: ++seq, ...e } as unknown as JaiEvent);
  const ask = (id: string, toolUseID: string, runId: string) => opts.onPermission!({ id, toolName: "shell", input: { command: "rm x" }, toolUseID, runId, preview: "rm x" });
  const permits = (id: string) => log.filter((l) => l.startsWith(`permit ${id} `));
  return { s, log, interrupts, signals, answers, ev, ask, permits };
}

test("interrupt は画面の問いをすぐ閉じ、子への deny cancelled は interrupt の答えの後に返す（子が interrupt に答えない時も画面を開いたままにしない）", async () => {
  const t = harness();
  assert.deepEqual(await t.s.start(), { ok: true });
  assert.equal(t.s.send("go", { text: "go", from: { kind: "user" } }), true);
  t.ev("r-1", { type: "run.started", inputIds: ["u-1"] });
  t.ask("p-1", "c-1", "r-1");
  await tick();
  assert.equal(t.signals.get("c-1")?.aborted, false);

  const pending = t.s.interrupt();
  await tick();
  // 画面の問いは interrupt の答えを待たずに閉じる。子へは interrupt だけが届き、deny はまだ送らない
  assert.equal(t.signals.get("c-1")?.aborted, true);
  assert.deepEqual(t.log, ["interrupt", "screen closed c-1"]);

  // 子が答えない（時間切れ）。その後で deny cancelled を 1 回だけ返す
  t.interrupts[0]!({ ok: false, kind: "timeout" });
  assert.equal(await pending, false);
  assert.deepEqual(t.log, ["interrupt", "screen closed c-1", "permit p-1 deny cancelled"]);
  await t.s.stop();
  assert.deepEqual(t.permits("p-1"), ["permit p-1 deny cancelled"], "deny は 1 回だけ");
});

test("interrupt の答えを待つ間に始まった次の run の問いは閉じない（閉じるのは interrupt を呼んだ時に開いていた問いだけ）", async () => {
  const t = harness();
  await t.s.start();
  t.s.send("go", { text: "go", from: { kind: "user" } });
  t.ev("r-1", { type: "run.started", inputIds: ["u-1"] });
  t.ask("p-1", "c-1", "r-1");
  await tick();

  const pending = t.s.interrupt();
  await tick();
  // 答えの前に、子が前の run を閉じ、次の発言の run が始まって新しい問いを出す
  t.ev("r-1", { type: "run.cancelled" });
  assert.equal(t.s.state, "ready");
  assert.equal(t.s.send("next", { text: "next", from: { kind: "user" } }), true);
  t.ev("r-2", { type: "run.started", inputIds: ["u-2"] });
  t.ask("p-2", "c-2", "r-2");
  await tick();

  t.interrupts[0]!({ ok: true });
  assert.equal(await pending, true);
  await tick();
  assert.deepEqual(t.permits("p-1"), ["permit p-1 deny cancelled"]);
  assert.deepEqual(t.permits("p-2"), [], "次の run の問いへ deny を返さない");
  assert.equal(t.signals.get("c-2")?.aborted, false, "次の run の画面の問いは開いたまま");

  // 次の run の問いは普通に答えられる
  t.answers.get("c-2")!({ decision: "allow" });
  await tick();
  assert.deepEqual(t.permits("p-2"), ["permit p-2 allow"]);
  assert.ok(t.log.indexOf("interrupt") < t.log.indexOf("permit p-1 deny cancelled"));
  await t.s.stop();
});

test("interrupt の前に答えた問いは、interrupt で上書きしない", async () => {
  const t = harness();
  await t.s.start();
  t.s.send("go", { text: "go", from: { kind: "user" } });
  t.ev("r-1", { type: "run.started", inputIds: ["u-1"] });
  t.ask("p-1", "c-1", "r-1");
  await tick();
  t.answers.get("c-1")!({ decision: "allow" });
  await tick();

  const pending = t.s.interrupt();
  t.interrupts[0]!({ ok: true });
  assert.equal(await pending, true);
  assert.deepEqual(t.log, ["permit p-1 allow", "interrupt"]);
  await t.s.stop();
});
