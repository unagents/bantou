import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRig } from "./fake-codex.js";

const S = "s";
const msg = (i: number) => ({ from: "p", text: `T${i}.` });
const tok = (i: number) => `T${i}.`;

test("待機中: 列に入れて 1 回だけ処理される", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.d.submit(S, msg(1));
  await r.advance(30_000);
  assert.equal(r.c.count(tok(1)), 1);
  assert.equal(r.d.pendingCount(S), 0);
});

test("不具合2: 作業中に入れた後 Esc で中断しても、知らせが動く（turn を始めさせる）", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.d.submit(S, msg(1));
  await r.advance(2_000); // 列に入った
  r.d.submit(S, msg(2));
  r.c.turn = { text: "user", endAt: r.c.now + 100_000 }; // 利用者の turn が走る
  r.c.changed = true;
  await r.advance(500);
  r.c.userAbort();
  await r.advance(120_000);
  assert.equal(r.c.count(tok(1)), 1);
  assert.equal(r.c.count(tok(2)), 1);
  assert.deepEqual(r.c.violations, []);
});

test("不具合3: 眠る途中に届いた知らせは、数に残り、眠り終えた時に起こせる", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.d.setStopping(S, true);
  r.d.submit(S, msg(1)); // 止まる途中に届く
  assert.equal(r.d.pendingCount(S), 1);
  r.c.sleep();
  await r.d.settle(S);
  assert.equal(r.d.pendingCount(S), 1); // 起こす材料が残っている
  r.d.setStopping(S, false);
  r.c.wake(false);
  await r.d.poke(S, { wake: true });
  await r.advance(30_000);
  assert.equal(r.c.count(tok(1)), 1);
});

test("不具合4: 列に入れた後に center を起動し直しても、2 回処理されない", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.d.submit(S, msg(1));
  await r.advance(1_000); // 列に入った（まだ始まっていない）
  assert.equal(r.c.queues.get("c0")!.length, 1);
  r.killCenter();
  await r.advance(60_000);
  assert.equal(r.c.count(tok(1)), 1);
});

test("列に残る物は最大 1 つ（前の物が confirmed になるまで渡さない）", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.d.submit(S, msg(1));
  await r.advance(500);
  r.d.submit(S, msg(2));
  await r.advance(500);
  assert.equal(r.c.queues.get("c0")!.length, 1);
  await r.advance(60_000);
  assert.equal(r.c.count(tok(1)) + r.c.count(tok(2)), 2);
});

test("選択の画面が出ている間は端末に書かない", async () => {
  const r = makeRig();
  r.c.askSelect();
  r.d.submit(S, msg(1));
  await r.advance(60_000);
  assert.deepEqual(r.c.violations, []);
  assert.equal(r.c.count(tok(1)), 0);
  r.c.dismiss();
  await r.advance(60_000);
  assert.equal(r.c.count(tok(1)), 1);
});

test("記録に出ない物は、待機中が続くと held に戻して渡し直す（再送の印）。3 回尽くしたら捨てず預かり、起き直した時にまた試す", async () => {
  const r = makeRig();
  r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []);
  r.c.recordDelay = 10_000_000; // 記録に出ない
  r.d.submit(S, msg(1));
  await r.advance(400_000);
  assert.equal(r.d.pendingCount(S), 1); // 捨てない
  assert.ok(r.logs.some((l) => l.includes("尽くした")));
  r.c.recordDelay = 1000;
  r.c.wake(false);
  await r.d.poke(S, { wake: true });
  await r.advance(100_000);
  assert.equal(r.d.pendingCount(S), 0);
});

test("改名: 預かりが先の名前へ移り、前の名前の file は消える", async () => {
  const r = makeRig("a");
  r.c.askSelect();
  r.d.submit("a", msg(1));
  assert.ok(r.disk.has("a"));
  r.d.rename("a", "b");
  assert.equal(r.disk.has("a"), false);
  assert.equal(r.d.pendingCount("b"), 1);
  assert.ok(r.disk.has("b"));
});

test("依頼の文（transient）: 預かりに数えない・file に残さない", async () => {
  const r = makeRig();
  r.c.askSelect();
  r.d.submit(S, msg(1), { transient: true });
  assert.equal(r.d.pendingCount(S), 0);
  assert.equal(r.disk.has(S), false);
});
