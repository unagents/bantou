/**
 * 起こし直した子の許可の問い（session.ts）。子は問いの id を子ごとに p-1 から振り直すので、前の子に答えた・deny した印を
 * 持ち越すと、起こし直した子の同じ id の問いに答えが届かず、子は待ち続ける。偽の driver で、子ごとに届いた答えを見る。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJaiSession, type JaiApprovalAnswer } from "../../../src/plugins/jai/session.ts";
import type { JaiSdkDriver, JaiSdkDriverOptions, JaiSdkExit } from "../../../src/plugins/jai/sdk-driver.ts";
import type { JaiEvent } from "../../../src/plugins/jai/sdk-types.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));

function harness() {
  const log: string[] = [];
  const opts: JaiSdkDriverOptions[] = [];
  const drivers: { exited: JaiSdkExit | null }[] = [];
  const make = (n: number): JaiSdkDriver & { exited: JaiSdkExit | null } => ({
    pid: 4000 + n, exited: null, writable: true,
    start: async () => ({ ok: true, sessionId: "s-1" }),
    input: () => true,
    interrupt: async () => { log.push(`child${n} interrupt`); return { ok: true }; },
    setModel: async () => ({ ok: true }),
    permit: (id, r) => { log.push(`child${n} permit ${id} ${r.behavior}${r.behavior === "deny" ? ` ${r.message}` : ""}`); return true; },
    stop: async () => ({ code: 0, signal: null }),
    descendants: () => [],
  });
  const answers = new Map<string, (a: JaiApprovalAnswer) => void>();
  const s = createJaiSession({
    inputIdPrefix: "u-",
    command: "x", args: [], cwd: "/", env: {}, plan: () => ({ options: {} as never }), emit: () => {},
    decide: (ask, signal) => new Promise<JaiApprovalAnswer>((resolve) => {
      answers.set(ask.toolUseId, resolve);
      signal.addEventListener("abort", () => resolve({ decision: "deny", reason: "cancelled" }), { once: true });
    }),
    driverFactory: (o) => { opts.push(o); const d = make(opts.length); drivers.push(d); return d; },
  });
  let seq = 0;
  const ev = (child: number, e: Record<string, unknown>) => opts[child - 1]!.onEvent!({ runId: `r${child}`, seq: ++seq, ...e } as unknown as JaiEvent);
  const ask = (child: number, id: string, toolUseID: string) => opts[child - 1]!.onPermission!({ id, toolName: "shell", input: { command: "rm x" }, toolUseID, runId: `r${child}`, preview: "rm x" });
  /** 子 1 が落ち、子 2 で起こし直す（記録の在る会話なので続きから）。 */
  const crash = async () => {
    drivers[0]!.exited = { code: 1, signal: null };
    opts[0]!.onExit!({ code: 1, signal: null });
    for (let i = 0; i < 50 && s.state !== "ready"; i++) await tick();
    assert.equal(s.state, "ready");
    assert.equal(opts.length, 2);
  };
  return { s, log, answers, ev, ask, crash };
}

test("前の子で答えた問いと同じ id の、起こし直した子の問いにも答えが届く", async () => {
  const t = harness();
  await t.s.start();
  t.s.send("a", { text: "a", from: { kind: "user" } });
  t.ev(1, { type: "run.started", inputIds: ["u-1"] });
  t.ask(1, "p-1", "c-1");
  await tick();
  t.answers.get("c-1")!({ decision: "allow" });
  await tick();
  t.ev(1, { type: "run.completed" });
  await t.crash();

  t.s.send("b", { text: "b", from: { kind: "user" } });
  t.ev(2, { type: "run.started", inputIds: ["u-2"] });
  t.ask(2, "p-1", "c-9");
  await tick();
  t.answers.get("c-9")!({ decision: "allow" });
  await tick();
  assert.deepEqual(t.log, ["child1 permit p-1 allow", "child2 permit p-1 allow"]);
  await t.s.stop();
});

test("前の子で deny した問いと同じ id の、起こし直した子の問いも interrupt で deny cancelled が届く", async () => {
  const t = harness();
  await t.s.start();
  t.s.send("a", { text: "a", from: { kind: "user" } });
  t.ev(1, { type: "run.started", inputIds: ["u-1"] });
  t.ask(1, "p-1", "c-1");
  await tick();
  assert.equal(await t.s.interrupt(), true);
  t.ev(1, { type: "run.cancelled" });
  await t.crash();

  t.s.send("b", { text: "b", from: { kind: "user" } });
  t.ev(2, { type: "run.started", inputIds: ["u-2"] });
  t.ask(2, "p-1", "c-9");
  await tick();
  assert.equal(await t.s.interrupt(), true);
  await tick();
  assert.deepEqual(t.log, ["child1 interrupt", "child1 permit p-1 deny cancelled", "child2 interrupt", "child2 permit p-1 deny cancelled"]);
  await t.s.stop();
});
