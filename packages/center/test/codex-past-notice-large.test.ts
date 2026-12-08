/** 前の会話の照合: 大きい記録 file（知らせの行が末尾 4 MiB より前）でも誤らず、読む間に event loop を長く塞がない。 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readPastNoticeTurn } from "../src/agents/codex/past-notice.js";
import { testTmp } from "./helpers/test-tmp.js";

const work = mkdtempSync(join(testTmp(), "tmp-pastlarge-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
const iso = (t: number): string => new Date(t).toISOString();
const line = (t: number, payload: object): string => JSON.stringify({ timestamp: iso(t), type: "event_msg", payload });

test("前の会話の照合: 40 MiB の記録の先頭の知らせと turn の終わりを見つけ、読む間の event loop の止まりは 150 ms 未満", async () => {
  const T = Date.parse("2026-01-02T03:04:05.000Z");
  const TEXT = "[messenger message from o-cap]\nLARGE-NOTICE";
  const filler = line(T + 2, { type: "agent_message", message: "x".repeat(2000) });
  const lines = [line(T, { type: "task_started", turn_id: "t1" }), line(T + 1, { type: "user_message", message: TEXT })];
  for (let i = 0; i < 20_000; i++) lines.push(filler);
  lines.push(line(T + 3, { type: "task_complete", turn_id: "t1", last_agent_message: "ok" }));
  const f = join(work, "big.jsonl");
  writeFileSync(f, lines.join("\n") + "\n");
  let last = Date.now();
  let worst = 0;
  const tick = setInterval(() => {
    const n = Date.now();
    worst = Math.max(worst, n - last);
    last = n;
  }, 5);
  const r = await readPastNoticeTurn(f, TEXT, T);
  worst = Math.max(worst, Date.now() - last);
  clearInterval(tick);
  assert.deepEqual(r, { found: true, end: "complete", endAt: T + 3, startAt: T + 1 });
  assert.ok(worst < 150, `event loop が ${worst} ms 止まった`);
});
