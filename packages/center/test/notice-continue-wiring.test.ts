/**
 * 同じ会話で起き直した時の続きを促す 1 行（CONTINUE_TEXT）を、daemon と同じ配線（stand-in-bridge の pastDelivered → 配送の pastNotice、
 * codex の signals の pastTurn で実際の記録 file を読む、classifyPastNotice）で確かめる。
 * a. 知らせが記録に出た直後に改名（停止の時刻あり）→ 同じ会話で起きる → 促す 1 行が 1 回、本文は入れ直さない
 * b. center の終了と起動し直し（停止の時刻が file に無い・restore）→ 同じ
 * c. 知らせの turn が終わってから改名 → 0 回
 * d. 利用者が中断してから改名 → 0 回
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { classifyPastNotice } from "../src/agents/codex/past-notice.js";
import { createCodexSignals } from "../src/agents/codex/signals.js";
import { type PendingRecord } from "../src/notice-delivery.js";
import { createStandInBridge } from "../src/stand-in-bridge.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-contwire-"));
test.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const CONTINUE_TEXT = "[bantou] 直前の知らせの処理が、session の停止で途中で切れた。まだ終わっていなければ、続きをする。";
const CONV = "019b7ca9-91ad-7001-8000-0000300000c3";
const TEXT = "[messenger message from o-cap]\nCONT-WIRING-NOTICE";
const iso = (t: number): string => new Date(t).toISOString();
const line = (t: number, payload: object): string => JSON.stringify({ timestamp: iso(t), type: "event_msg", payload });
const userLine = (t: number, text: string): string => line(t, { type: "user_message", message: text });
const started = (t: number, id: string): string => line(t, { type: "task_started", turn_id: id });
const complete = (t: number, id: string): string => line(t, { type: "task_complete", turn_id: id, last_agent_message: "ok" });
const aborted = (t: number, id: string): string => line(t, { type: "turn_aborted", turn_id: id, reason: "interrupted" });

function home(name: string, lines: string[]): string {
  const dir = join(work, name);
  const day = join(dir, "sessions", "2026", "01", "02");
  mkdirSync(day, { recursive: true });
  const meta = JSON.stringify({ timestamp: iso(1), type: "session_meta", payload: { id: CONV } });
  writeFileSync(join(day, `rollout-2026-01-02T03-04-05-${CONV}.jsonl`), [meta, ...lines].join("\n") + "\n");
  return dir;
}

async function scene(codexHome: string, rec: PendingRecord) {
  const signals = createCodexSignals({ host: { log: () => {} }, intervalMs: 60_000 });
  signals.source.start({ home: { dir: codexHome }, launchedAt: Date.now(), conversationId: CONV, onEvents: () => {} } as never);
  signals.source.stop();
  const logs: string[] = [];
  const sent: string[] = [];
  const bridge = createStandInBridge({
    gate: { sync: async () => {}, drop: async () => {} },
    isStandIn: () => true,
    isSleeping: () => false,
    stateOf: () => "idle",
    enqueue: async (_n, text) => {
      sent.push(text);
      return { queued: true } as never;
    },
    probe: () => ({ running: true, state: "idle", conversationId: CONV, afterAbort: false, firstTurnStarted: true, ready: true }) as never,
    // 同じ会話の記録に在るか（supervisor.hasNotice の代わりに、同じ file を pastTurn で読む）。center が後から送った行（促す 1 行）は sent で見る
    alreadyDelivered: async (_n, text, conv, _since, sentAt) => {
      if (sent.includes(text)) return true;
      return (await signals.messages.pastTurn(conv ?? CONV, text, sentAt ?? 0)).found;
    },
    pastDelivered: async (_n, text, conv, at, stopAt) => {
      try {
        return classifyPastNotice(await signals.messages.pastTurn(conv, text, at), stopAt);
      } catch {
        return "unknown" as const;
      }
    },
    timing: { timerMs: 0, idleResendMs: 60_000 },
    log: (m: string) => logs.push(m),
  } as never);
  bridge.delivery.restore("s", [rec]);
  for (let i = 0; i < 5; i++) await bridge.delivery.poke("s", { wake: true });
  return { bridge, sent, logs };
}

const T0 = Date.parse("2026-01-02T03:04:10.000Z");
const handed = (o: Partial<PendingRecord> = {}): PendingRecord => ({ text: TEXT, status: "handed", route: "terminal", conversationId: CONV, at: T0, resends: 0, ...o });
const count = (xs: string[], t: string): number => xs.filter((x) => x === t).length;

test("a. 知らせが記録に出た直後に改名 → 同じ会話で起きる → 促す 1 行が 1 回、本文は入れ直さない", async () => {
  const stopAt = T0 + 2_000;
  const h = home("a", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), aborted(stopAt + 200, "n1")]);
  const r = await scene(h, handed({ stoppedAt: stopAt }));
  assert.equal(count(r.sent, CONTINUE_TEXT), 1, r.logs.join("\n"));
  assert.equal(r.sent.filter((x) => x.includes("CONT-WIRING-NOTICE")).length, 0, r.logs.join("\n"));
  for (let i = 0; i < 3; i++) await r.bridge.delivery.poke("s", { wake: true });
  assert.equal(count(r.sent, CONTINUE_TEXT), 1);
});

test("b. center の終了と起動し直し（停止の時刻なし・終わりの行なし）→ 促す 1 行が 1 回、本文は入れ直さない", async () => {
  const h = home("b", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT)]);
  const r = await scene(h, handed());
  assert.equal(count(r.sent, CONTINUE_TEXT), 1, r.logs.join("\n"));
  assert.equal(r.sent.filter((x) => x.includes("CONT-WIRING-NOTICE")).length, 0);
});

test("c. 知らせの turn が終わってから改名 → 促す 1 行は 0 回", async () => {
  const h = home("c", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), complete(T0 + 900, "n1")]);
  const r = await scene(h, handed({ stoppedAt: T0 + 5_000 }));
  assert.deepEqual(r.sent, [], r.logs.join("\n"));
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
});

test("d. 利用者が中断してから改名 → 促す 1 行は 0 回", async () => {
  const h = home("d", [started(T0 + 100, "n1"), userLine(T0 + 100, TEXT), aborted(T0 + 900, "n1")]);
  const r = await scene(h, handed({ stoppedAt: T0 + 30_000 }));
  assert.deepEqual(r.sent, [], r.logs.join("\n"));
  assert.equal(r.bridge.delivery.hasUnits("s"), false);
});
