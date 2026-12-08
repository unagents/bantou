/**
 * 同じ会話で起き直した時の続きを促す 1 行（CONTINUE_TEXT）は、知らせの turn の始まりが今の起動より前で、終わりの行が無い（または停止による中断）時だけ。
 * 今の起動より後に始まった turn（起き直した codex の列から始まった知らせの turn）は、終わるまで待つ。
 * 配線は notice-continue-wiring と同じ（codex の signals の pastTurn で記録 file を読む → classifyPastNotice → 配送）。
 */
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyPastNotice } from "../src/agents/codex/past-notice.js";
import { createCodexSignals } from "../src/agents/codex/signals.js";
import { CONTINUE_TEXT, type PendingRecord } from "../src/notice-delivery.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-contboot-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const CONV = "019b7ca9-91ad-7001-8000-0000300000d4";
const TEXT = "[messenger message from o-cap]\nCONT-BOOT-NOTICE";
const iso = (t: number): string => new Date(t).toISOString();
const line = (t: number, payload: object): string => JSON.stringify({ timestamp: iso(t), type: "event_msg", payload });
const userLine = (t: number, text: string): string => line(t, { type: "user_message", message: text });
const started = (t: number, id: string): string => line(t, { type: "task_started", turn_id: id });
const complete = (t: number, id: string): string => line(t, { type: "task_complete", turn_id: id, last_agent_message: "ok" });
const aborted = (t: number, id: string): string => line(t, { type: "turn_aborted", turn_id: id, reason: "interrupted" });

function home(name: string, lines: string[]): { dir: string; add: (l: string[]) => void } {
  const dir = join(work, name);
  const day = join(dir, "sessions", "2026", "01", "02");
  mkdirSync(day, { recursive: true });
  const file = join(day, `rollout-2026-01-02T03-04-05-${CONV}.jsonl`);
  const meta = JSON.stringify({ timestamp: iso(1), type: "session_meta", payload: { id: CONV } });
  writeFileSync(file, [meta, ...lines].join("\n") + "\n");
  return { dir, add: (l) => appendFileSync(file, l.join("\n") + "\n") };
}

const T0 = Date.parse("2026-01-02T03:04:10.000Z");
/** center の起動（SIGKILL の後の新しい center）の時刻。 */
const BOOT = T0 + 250;

function scene(codexHome: string, bootAt: number) {
  const signals = createCodexSignals({ host: { log: () => {} }, intervalMs: 60_000 });
  signals.source.start({ home: { dir: codexHome }, launchedAt: Date.now(), conversationId: CONV, onEvents: () => {} } as never);
  signals.source.stop();
  const logs: string[] = [];
  const sent: string[] = [];
  const probe = { running: true, state: "idle", conversationId: CONV, afterAbort: false, firstTurnStarted: true, ready: true, launchedAt: bootAt } as Record<string, unknown>;
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => probe.state,
    enqueue: async (_n: string, text: string) => (sent.push(text), probe.workOnSend && (probe.state = "working"), { queued: true }),
    probe: () => probe,
    alreadyDelivered: async (_n: string, text: string, conv?: string, _since?: number, sentAt?: number) => {
      if (sent.includes(text)) return true;
      return (await signals.messages.pastTurn(conv ?? CONV, text, sentAt ?? 0)).found;
    },
    // supervisor.pastNotice と同じ: 今の起動の時刻を渡す
    pastDelivered: async (_n: string, text: string, conv: string, at: number, stopAt?: number) => {
      try {
        return classifyPastNotice(await signals.messages.pastTurn(conv, text, at), stopAt, probe.launchedAt as number);
      } catch {
        return "unknown" as const;
      }
    },
    timing: { timerMs: 0, idleResendMs: 60_000 },
    log: (m: string) => logs.push(m),
  } as never);
  const poke = async (n = 4) => {
    for (let i = 0; i < n; i++) await bridge.delivery.poke("s", { wake: true });
  };
  return { bridge, sent, logs, probe, poke };
}

const handed = (o: Partial<PendingRecord> = {}): PendingRecord => ({ text: TEXT, status: "handed", route: "queue", conversationId: CONV, at: T0, resends: 0, ...o });
const count = (xs: string[], t: string): number => xs.filter((x) => x === t).length;

test("SIGKILL の後、起き直した codex で知らせの turn が始まった（動いている）→ 促す 1 行は入らない。終わった後も 0 回", async () => {
  // 起動の前は記録に無い。起き直した codex の列から turn が始まる（BOOT の後）
  const h = home("live", []);
  const r = scene(h.dir, BOOT);
  r.bridge.delivery.restore("s", [handed()]);
  await r.poke();
  h.add([started(BOOT + 500, "n1"), userLine(BOOT + 500, TEXT)]);
  r.probe.state = "working";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0, r.logs.join("\n"));
  // 終わりの行が書かれてから待機中になる
  h.add([complete(BOOT + 900, "n1")]);
  r.probe.state = "idle";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0, r.logs.join("\n"));
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
  assert.equal(r.sent.filter((x) => x.includes("CONT-BOOT-NOTICE")).length, 0, "本文は入れ直さない");
});

test("起動の前に始まって切れた turn → 促す 1 行が 1 回", async () => {
  const h = home("before", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT)]);
  const r = scene(h.dir, BOOT);
  r.bridge.delivery.restore("s", [handed()]);
  await r.poke();
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 1, r.logs.join("\n"));
});

test("起動の後に始まって利用者が中断した turn → 0 回（前の起動の停止の時刻が残っていても）", async () => {
  const h = home("abort", []);
  const r = scene(h.dir, BOOT);
  r.bridge.delivery.restore("s", [handed({ stoppedAt: T0 + 150 })]);
  await r.poke();
  h.add([started(BOOT + 500, "n1"), userLine(BOOT + 500, TEXT)]);
  r.probe.state = "working";
  await r.poke();
  h.add([aborted(BOOT + 3_000, "n1")]);
  r.probe.state = "idle";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0, r.logs.join("\n"));
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
});

test("起動の後に始まって、また center の停止で切れた turn → 次の起動で 1 回", async () => {
  const h = home("again", []);
  const r = scene(h.dir, BOOT);
  r.probe.state = "working"; // 起き直した codex の turn が動いている間に戻す（待機中のまま終わりの行が無ければ、切れた物と見る）
  r.bridge.delivery.restore("s", [handed()]);
  h.add([started(BOOT + 500, "n1"), userLine(BOOT + 500, TEXT)]);
  r.probe.state = "working";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0);
  // file に残る形（この起動では切れていない）
  let kept: PendingRecord[] = [];
  const persisted = (r.bridge.delivery as unknown as { hasUnits: (s: string) => boolean }).hasUnits("s");
  assert.equal(persisted, true);
  kept = [handed()];
  // 次の起動（turn は終わりの行の無いまま）
  const r2 = scene(h.dir, BOOT + 10_000);
  r2.bridge.delivery.restore("s", kept);
  await r2.poke();
  await r2.poke();
  assert.equal(count(r2.sent, CONTINUE_TEXT), 1, r2.logs.join("\n"));
});

test("classifyPastNotice: 終わりの行が無くても、始まりが起動の後なら running。起動の前なら resend。起動の時刻が無ければ今まで通り", () => {
  assert.equal(classifyPastNotice({ found: true, end: "open", endAt: null, startAt: BOOT + 1 }, undefined, BOOT), "running");
  assert.equal(classifyPastNotice({ found: true, end: "open", endAt: null, startAt: BOOT - 1 }, undefined, BOOT), "resend");
  assert.equal(classifyPastNotice({ found: true, end: "open", endAt: null, startAt: null }, undefined, BOOT), "resend");
  assert.equal(classifyPastNotice({ found: true, end: "open", endAt: null, startAt: BOOT + 1 }, undefined), "resend");
  // 起動の後に始まり、今の起動での停止による中断 → resend
  assert.equal(classifyPastNotice({ found: true, end: "aborted", endAt: BOOT + 5_000, startAt: BOOT + 1 }, BOOT + 5_000, BOOT), "resend");
});

test("今の起動の後に始まった turn が、待機中になっても終わりの行が無い → 切れた物として 1 回（残し続けない）", async () => {
  const h = home("idle-open", []);
  const r = scene(h.dir, BOOT);
  r.probe.state = "working"; // 起き直した codex の turn が動いている間に戻す（待機中のまま終わりの行が無ければ、切れた物と見る）
  r.bridge.delivery.restore("s", [handed()]);
  h.add([started(BOOT + 500, "n1"), userLine(BOOT + 500, TEXT)]);
  r.probe.state = "working";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0);
  r.probe.state = "idle";
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 1, r.logs.join("\n"));
});

test("center は動いたまま codex だけが起き直す（改名・落ちて起き直す）: 前の process で始まって終わりの行が無い turn → 1 回", async () => {
  const h = home("relaunch", []);
  const r = scene(h.dir, BOOT);
  // 今の process で渡す（渡した時の起動の時刻 = BOOT）。渡すと turn が始まる
  r.probe.workOnSend = true;
  r.bridge.deliverAwake("s", { from_name: "o-cap", text: "CONT-BOOT-NOTICE" } as never);
  await r.poke(1);
  assert.equal(r.sent.length, 1, r.logs.join("\n"));
  r.probe.workOnSend = false;
  h.add([started(Date.now(), "n1"), userLine(Date.now(), r.sent[0]!)]);
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 0);
  // codex だけが落ちて起き直した（停止の依頼は無い。center の起動の時刻は変わらない）
  r.probe.launchedAt = Date.now() + 1_000;
  r.probe.state = "idle";
  await r.poke();
  await r.poke();
  assert.equal(count(r.sent, CONTINUE_TEXT), 1, r.logs.join("\n"));
});
