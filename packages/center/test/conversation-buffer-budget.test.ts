import assert from "node:assert/strict";
import { test } from "node:test";
import { BUFFER_BUDGET_MAX_BYTES, createBufferBudget } from "../src/conversation/buffer-budget.js";
import type { UnsequencedEvent } from "../src/conversation/normalize.js";

const text = (sid: string, i: number, pad = 1000): UnsequencedEvent => ({
  kind: "assistant_block",
  messageId: `m${i}`,
  index: 0,
  block: "text",
  text: `t${i}` + "x".repeat(pad),
  at: i,
  sessionId: sid,
});
const seqs = (es: { seq: number }[]) => es.map((e) => e.seq);

test("既定の全体の上限は 64 MiB", () => {
  assert.equal(BUFFER_BUDGET_MAX_BYTES, 64 * 1024 * 1024);
});

test("合計が上限を越えると眠っている session の古い方から捨て、動いている session の最新は守る", () => {
  const drops: { key: string; dropped: number }[] = [];
  const b = createBufferBudget({ maxTotalBytes: 50_000, onBudgetDrop: (d) => drops.push(d) });
  for (let i = 0; i < 20; i++) b.append("old-sleep", text("s1", i));
  for (let i = 0; i < 10; i++) b.append("new-sleep", text("s2", i));
  b.setState("old-sleep", "sleeping");
  b.setState("new-sleep", "stopped");
  for (let i = 0; i < 20; i++) b.append("run", text("s3", i));
  assert.ok(b.totalBytes() <= 50_000);
  // 動いている session は何も捨てられていない
  assert.equal(b.log("run").size(), 20);
  assert.equal(b.log("run").droppedBefore(), null);
  // 最後に動いたのが古い眠っている session から捨てる
  const old = b.log("old-sleep");
  assert.ok(old.droppedBefore() !== null);
  assert.equal(drops[0]!.key, "old-sleep");
  assert.equal(old.oldestSeq() === null ? old.headSeq() + 1 : old.oldestSeq(), old.droppedBefore());
  // old-sleep が空になるまで new-sleep には手を付けない
  if (old.size() > 0) assert.equal(b.log("new-sleep").droppedBefore(), null);
});

test("眠っている分で足りなければ動いている session の古い方を捨てるが最新の 1 件は残す", () => {
  const b = createBufferBudget({ maxTotalBytes: 5_000 });
  for (let i = 0; i < 5; i++) b.append("a", text("s1", i));
  b.setState("a", "sleeping");
  for (let i = 0; i < 20; i++) b.append("r", text("s2", i, 3000));
  assert.equal(b.log("a").size(), 0);
  assert.equal(b.log("r").size(), 1);
  assert.equal(b.log("r").latest(1)[0]!.seq, 20);
});

test("resume の後も seq が続き、前の分が読め、divider(restart) が入る", () => {
  const b = createBufferBudget();
  for (let i = 0; i < 3; i++) b.append("k", text("s1", i, 10));
  b.setState("k", "stopped");
  const d = b.resume("k", { at: 99, sessionId: "s1" });
  assert.equal(d.seq, 4);
  assert.equal(d.kind, "divider");
  assert.ok(d.kind === "divider" && d.reason === "restart");
  assert.equal(b.state("k"), "running");
  const e = b.append("k", text("s1", 5, 10));
  assert.equal(e.seq, 5);
  assert.deepEqual(seqs(b.log("k").latest(10)), [1, 2, 3, 4, 5]);
  assert.deepEqual(seqs(b.log("k").before(4, 10)), [1, 2, 3]);
});

test("眠らせても止めても残り、消すと捨てる", () => {
  const b = createBufferBudget();
  b.append("k", text("s1", 0, 10));
  b.append("k", text("s1", 1, 10));
  b.setState("k", "sleeping");
  assert.equal(b.log("k").size(), 2);
  b.setState("k", "stopped");
  assert.equal(b.peek("k")!.size(), 2);
  const before = b.totalBytes();
  assert.ok(before > 0);
  b.remove("k");
  assert.equal(b.peek("k"), undefined);
  assert.equal(b.totalBytes(), 0);
  assert.deepEqual(b.keys(), []);
});

test("新しい集まり（center の起動を模す）は別の epoch で空から", () => {
  const a = createBufferBudget();
  a.append("k", text("s1", 0, 10));
  const b = createBufferBudget();
  assert.notEqual(a.epoch, b.epoch);
  assert.equal(typeof b.epoch, "string");
  assert.ok(b.epoch.length > 0);
  assert.equal(b.peek("k"), undefined);
  assert.equal(b.totalBytes(), 0);
  assert.equal(b.log("k").headSeq(), 0);
  assert.equal(b.append("k", text("s1", 0, 10)).seq, 1);
});

test("dropOldest は keep 件を残し、空にすると境は次の seq", () => {
  const b = createBufferBudget();
  const log = b.log("k");
  for (let i = 0; i < 3; i++) b.append("k", text("s1", i, 10));
  assert.ok(log.dropOldest(2) > 0);
  assert.equal(log.droppedBefore(), 2);
  assert.equal(log.dropOldest(2), 0);
  log.dropOldest();
  log.dropOldest();
  assert.equal(log.size(), 0);
  assert.equal(log.bytes(), 0);
  assert.equal(log.droppedBefore(), 4);
  assert.equal(b.append("k", text("s1", 9, 10)).seq, 4);
});

test("rename: buffer と状態を新しい key へ移す。新しい key の前の buffer は捨てる", () => {
  const b = createBufferBudget({ epoch: "e" });
  b.append("a", text("s1", 1, 10));
  b.append("a", text("s1", 2, 10));
  b.setState("a", "sleeping");
  b.append("b", text("s2", 9, 10));
  b.rename("a", "b");
  assert.equal(b.peek("a"), undefined);
  assert.deepEqual(seqs(b.peek("b")!.latest(10)), [1, 2]);
  assert.equal(b.state("b"), "sleeping");
  assert.deepEqual(b.keys(), ["b"]);
  b.rename("none", "c");
  assert.equal(b.peek("c"), undefined);
});
