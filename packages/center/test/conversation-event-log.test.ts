import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEventLog, EVENT_LOG_MAX_BYTES, EVENT_LOG_MAX_EVENTS } from "../src/conversation/event-log.js";
import { TRUNCATE_KEEP_BYTES, type UnsequencedEvent } from "../src/conversation/normalize.js";

const SID = "s1";
const text = (i: number, pad = 0): UnsequencedEvent => ({
  kind: "assistant_block",
  messageId: `m${i}`,
  index: 0,
  block: "text",
  text: `t${i}` + "x".repeat(pad),
  at: i,
  sessionId: SID,
});
const result = (content: unknown): UnsequencedEvent => ({ kind: "tool_result", toolUseId: "tu", content, isError: false, at: 0, sessionId: SID });
const seqs = (es: { seq: number }[]) => es.map((e) => e.seq);

test("1 万件を流した後も件数・大きさが上限の中、before を繰り返すと境で止まる", () => {
  const drops: { dropped: number; droppedBefore: number }[] = [];
  const log = createEventLog({ onDrop: (d) => drops.push(d) });
  for (let i = 0; i < 10_000; i++) log.append(text(i, (i * 37) % 2000));
  assert.ok(log.size() <= EVENT_LOG_MAX_EVENTS);
  assert.ok(log.bytes() <= EVENT_LOG_MAX_BYTES);
  assert.equal(log.headSeq(), 10_000);
  const db = log.droppedBefore();
  assert.ok(db !== null && db > 1);
  assert.equal(log.oldestSeq(), db);
  assert.equal(drops.at(-1)!.droppedBefore, db);
  // onDrop に本文は渡らない
  assert.deepEqual(Object.keys(drops[0]!).sort(), ["dropped", "droppedBefore"]);

  // latest から before を繰り返す: 重ならず抜けず、最後は境（droppedBefore）に当たって空
  const got: number[] = [];
  let page = log.latest(40);
  while (page.length > 0) {
    got.unshift(...seqs(page));
    page = log.before(page[0]!.seq, 40);
  }
  assert.equal(got[0], db);
  assert.equal(got.at(-1), 10_000);
  assert.equal(got.length, 10_000 - db + 1);
  for (let i = 1; i < got.length; i++) assert.equal(got[i], got[i - 1]! + 1);
  // 境に当たった = これより前は残っていない（truncatedBefore の元）
  assert.ok(got[0]! === log.droppedBefore());
});

test("大きさの上限で捨てる（件数の上限より先に当たる）", () => {
  const log = createEventLog({ maxBytes: 10_000, maxEvents: 1000 });
  for (let i = 0; i < 100; i++) log.append(text(i, 500));
  assert.ok(log.bytes() <= 10_000);
  assert.ok(log.size() < 100);
  assert.equal(log.oldestSeq(), log.droppedBefore());
});

test("100 KiB の tool_result は先頭 16 KiB と truncated で入る。tool_call.input も同じ", () => {
  const log = createEventLog();
  const big = "a".repeat(100 * 1024);
  const r = log.append(result(big));
  assert.equal(r.kind, "tool_result");
  if (r.kind !== "tool_result") return;
  assert.equal(r.truncated, true);
  assert.equal(r.originalBytes, 100 * 1024);
  assert.equal(Buffer.byteLength(r.content as string), TRUNCATE_KEEP_BYTES);
  assert.ok(log.bytes() < 17 * 1024);

  const c = log.append({ kind: "tool_call", toolUseId: "tu2", name: "Write", input: { content: big }, at: 0, sessionId: SID });
  assert.ok(c.kind === "tool_call" && c.truncated === true && typeof c.input === "string");
  assert.ok(Buffer.byteLength(c.input as string) <= TRUNCATE_KEEP_BYTES);

  // 小さい物・切り詰め済みの物はそのまま
  const s = log.append(result("small"));
  assert.ok(s.kind === "tool_result" && s.content === "small" && s.truncated === undefined);
  const pre = log.append({ ...result("head"), truncated: true, originalBytes: 99 } as UnsequencedEvent);
  assert.ok(pre.kind === "tool_result" && pre.originalBytes === 99);
});

test("境の値: 空・1 件・境の seq", () => {
  const log = createEventLog({ maxEvents: 3 });
  assert.deepEqual(log.latest(10), []);
  assert.deepEqual(log.before(1, 10), []);
  assert.deepEqual(log.after(0), []);
  assert.equal(log.headSeq(), 0);
  assert.equal(log.oldestSeq(), null);
  assert.equal(log.droppedBefore(), null);

  log.append(text(1));
  assert.deepEqual(seqs(log.latest(1)), [1]);
  assert.deepEqual(seqs(log.latest(0)), []);
  assert.deepEqual(seqs(log.after(0)), [1]);
  assert.deepEqual(seqs(log.after(1)), []);
  assert.deepEqual(seqs(log.before(1, 5)), []);
  assert.deepEqual(seqs(log.before(2, 5)), [1]);
  assert.deepEqual(seqs(log.before(2, 0)), []);

  for (let i = 2; i <= 6; i++) log.append(text(i));
  // 3 件だけ残る: 4,5,6
  assert.equal(log.droppedBefore(), 4);
  assert.deepEqual(seqs(log.latest(10)), [4, 5, 6]);
  assert.deepEqual(seqs(log.latest(2)), [5, 6]);
  assert.deepEqual(seqs(log.before(4, 10)), []);
  assert.deepEqual(seqs(log.before(5, 10)), [4]);
  assert.deepEqual(seqs(log.before(100, 2)), [5, 6]);
  assert.deepEqual(seqs(log.after(3)), [4, 5, 6]); // 捨てた所より前からでも残っている分
  assert.deepEqual(seqs(log.after(5)), [6]);
  assert.deepEqual(seqs(log.after(6)), []);

  log.clear();
  assert.equal(log.size(), 0);
  assert.equal(log.bytes(), 0);
  assert.equal(log.droppedBefore(), 7);
  assert.equal(log.append(text(7)).seq, 7);
});

test("file を 1 つも作らない（作業 dir を見る）", () => {
  const dir = mkdtempSync(join(import.meta.dirname, ".event-log-"));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    const log = createEventLog({ maxEvents: 100, maxBytes: 64 * 1024 });
    for (let i = 0; i < 2000; i++) log.append(i % 10 === 0 ? result("r".repeat(80 * 1024)) : text(i, 100));
    log.latest(40);
    log.before(log.headSeq(), 40);
    log.after(0);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
