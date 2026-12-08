import assert from "node:assert/strict";
import { test } from "node:test";
import { NUDGE_TEXT, ABORT_PREFIX } from "../src/notice-delivery.js";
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

const conv0 = (r: ReturnType<typeof makeRig>) => { r.c.firstTurn = true; r.c.convId = "c0"; r.c.records.set("c0", []); r.c.queues.set("c0", []); };

test("同じ本文が 2 回来ても、2 回とも処理される（前の行で届いた事にしない）", async () => {
  const r = makeRig();
  conv0(r);
  r.d.submit(S, { from: "p", text: "OK" });
  await r.advance(500);
  r.d.submit(S, { from: "p", text: "OK" });
  r.d.submit(S, { from: "p", text: "OK" });
  await r.advance(120_000);
  assert.equal(r.c.processed.join("\n").split("\nOK").length - 1, 3);
  assert.equal(r.d.pendingCount(S), 0);
});

test("同じ本文: 最初の turn の前（会話の id 無し・terminal）でも 2 回処理される", async () => {
  const r = makeRig();
  r.d.submit(S, { from: "p", text: "OK" });
  await r.advance(500);
  r.d.submit(S, { from: "p", text: "OK" });
  await r.advance(120_000);
  assert.equal(r.c.count("OK"), 2);
  assert.deepEqual(r.c.violations, []);
});

test("同じ本文: 渡した後に center を落としても 2 回処理（再送は無い）", async () => {
  const r = makeRig();
  conv0(r);
  r.c.records.get("c0")!.push({ text: "[messenger message from p]\nOK", at: 0 });
  r.d.submit(S, { from: "p", text: "OK" });
  await r.advance(1_000);
  r.killCenter();
  await r.advance(120_000);
  assert.equal(r.c.count("OK"), 1);
  assert.equal(r.d.pendingCount(S), 0);
});

test("停止の依頼の後は渡さない: 引継ぎの turn の終わりから止まるまでの隙間を 50 ms きざみで全部動かす", async () => {
  for (let gap = 0; gap <= 1000; gap += 50) {
    const r = makeRig();
    conv0(r);
    r.d.setStopping(S, true); // 引継ぎを受け取って止めに掛かった
    await r.advance(gap);
    r.d.submit(S, msg(1));
    await r.advance(Math.max(0, 1000 - gap));
    assert.equal(r.c.queues.get("c0")!.length, 0, `gap=${gap}`);
    assert.equal(r.c.count(tok(1)), 0, `gap=${gap}`);
    r.c.sleep();
    await r.d.settle(S);
    assert.equal(r.d.pendingCount(S), 1, `gap=${gap}`); // 起こす材料が残る
    r.d.setStopping(S, false);
    r.c.wake(false);
    await r.d.poke(S, { wake: true });
    await r.advance(60_000);
    assert.equal(r.c.count(tok(1)), 1, `gap=${gap}`);
    assert.deepEqual(r.c.violations, []);
  }
});

test("停止の依頼が取り消されたら、止めずに渡す", async () => {
  const r = makeRig();
  conv0(r);
  r.d.setStopping(S, true);
  r.d.submit(S, msg(1));
  await r.advance(20_000);
  assert.equal(r.c.count(tok(1)), 0);
  r.d.setStopping(S, false);
  await r.d.poke(S);
  await r.advance(30_000);
  assert.equal(r.c.count(tok(1)), 1);
});

test("起動の指示の turn が終わるまで渡さない。渡ったと確かめられなくても、待機中が 15 秒続けば渡す", async () => {
  const r = makeRig();
  conv0(r);
  r.c.startupPending = true;
  r.d.submit(S, msg(1));
  await r.advance(10_000);
  assert.equal(r.c.queues.get("c0")!.length + r.c.count(tok(1)), 0);
  await r.advance(20_000); // 待機中が 15 秒続いた
  assert.equal(r.c.count(tok(1)), 1);
});

test("起動の指示が済んだら（待機中のうちに）すぐ渡す。指示の無い起動は準備完了まで渡さない", async () => {
  const r = makeRig();
  conv0(r);
  r.c.startupPending = true;
  r.c.ready = false;
  r.d.submit(S, msg(1));
  await r.advance(60_000);
  assert.equal(r.c.count(tok(1)), 0);
  r.c.ready = true;
  r.c.startupPending = false;
  r.c.changed = true;
  await r.advance(30_000);
  assert.equal(r.c.count(tok(1)), 1);
});

test("乱数 seed 63 の縮小: 渡した後に改名・再送に戻した物を、古い本文の行で届いた事にしない", async () => {
  const r = makeRig();
  conv0(r);
  r.c.records.get("c0")!.push({ text: "[messenger message from p]\nOK", at: 0 }); // 前に同じ本文が在る
  r.c.failNext = "timeout-ok"; // 入ったが時間切れ
  r.d.submit(S, { from: "p", text: "OK" });
  r.rename("t");
  await r.advance(500);
  r.killCenter();
  await r.advance(120_000);
  assert.equal(r.c.processed.join("\n").split("\nOK").length - 1, 1);
  assert.equal(r.d.pendingCount("t"), 0);
  assert.equal(r.disk.has(S), false);
});

// ---- 旧 delivery の skip の test の代わり（新しい動きで書き直した物） ----

test("[旧 notice 125] 入れられない間は預かり、入れられるようになったら入る。続けて来た message は 1 つにまとめ、各 1 回", async () => {
  const r = makeRig();
  conv0(r);
  r.c.askSelect();
  for (const i of [1, 2, 3]) r.d.submit(S, msg(i));
  await r.advance(20_000);
  assert.equal(r.c.processed.length, 0);
  r.c.dismiss();
  await r.advance(60_000);
  for (const i of [1, 2, 3]) assert.equal(r.c.count(tok(i)), 1);
  assert.ok(r.c.processed.length <= 2, "まとめて入る");
  assert.deepEqual(r.c.violations, []);
});

test("[旧 delivery 71] 状態不明（止まっている）・許可待ち・選択の間は端末に 1 byte も書かず、待機中で入る", async () => {
  const r = makeRig();
  r.d.submit(S, msg(1)); // 最初の turn の前 = terminal の道
  r.c.permission();
  r.c.sleep();
  await r.advance(30_000);
  assert.deepEqual(r.c.violations, []);
  assert.equal(r.c.processed.length, 0);
  r.c.wake(false);
  await r.d.poke(S, { wake: true });
  await r.advance(30_000);
  assert.equal(r.c.count(tok(1)), 1);
  assert.deepEqual(r.c.violations, []);
});

test("[旧 delivery 124] 遅れて記録に出る物（2.5 秒）は、入れ直さず 1 回だけ処理される（再送の印も付かない）", async () => {
  const r = makeRig();
  conv0(r);
  r.c.recordDelay = 2_500;
  r.d.submit(S, msg(1));
  await r.advance(120_000);
  assert.equal(r.c.count(tok(1)), 1);
  assert.ok(!r.c.processed.some((t) => t.startsWith("[resend]")));
});

test("[旧 delivery 144] 確かめている間に来た知らせも、順番を守って待ち、届けば続けて入る", async () => {
  const r = makeRig();
  conv0(r);
  r.d.submit(S, msg(1));
  await r.advance(300);
  r.d.submit(S, msg(2));
  r.d.submit(S, msg(3));
  assert.ok(r.c.queues.get("c0")!.length <= 1);
  await r.advance(120_000);
  assert.deepEqual(r.c.processed.map((t) => t.match(/T\d/g)?.join("")).filter(Boolean).join(","), "T1,T2T3");
  assert.equal(r.d.pendingCount(S), 0);
});

test("[旧 delivery 237] 入れ直しを尽くして預かった物は先頭から外れ、後ろの物が先に通る", async () => {
  const r = makeRig();
  conv0(r);
  r.c.recordDelay = 10_000_000; // 1 つ目は記録に出ない
  r.d.submit(S, msg(1));
  await r.advance(400_000);
  assert.ok(r.logs.some((l) => l.includes("尽くした")));
  r.c.recordDelay = 1000;
  r.d.submit(S, msg(2));
  await r.advance(60_000);
  assert.ok(r.c.count(tok(2)) >= 1);
  assert.equal(r.c.count(tok(2)), 1);
});

test("[旧 delivery 274] 列に入れた物は、待機中が 15 秒続くまで nudge も再送もしない。続いたら nudge（本文は送り直さない）", async () => {
  const r = makeRig();
  conv0(r);
  r.c.queueDelay = 10_000_000; // 列が動かない
  r.d.submit(S, msg(1));
  await r.advance(10_000); // 渡してから 15 秒に届かない
  assert.equal(r.c.processed.length, 0);
  await r.advance(20_000);
  assert.ok(r.c.processed.includes(NUDGE_TEXT));
  assert.equal(r.c.count(tok(1)), 0);
});

test("[旧 review 32] 依頼の文（transient）は、眠った後に起こさない・数えない・file に残さない・再送しない", async () => {
  const r = makeRig();
  conv0(r);
  r.c.recordDelay = 10_000_000;
  r.d.submit(S, msg(1), { transient: true });
  await r.advance(500);
  r.c.sleep();
  await r.d.settle(S);
  assert.equal(r.d.pendingCount(S), 0);
  assert.equal(r.disk.has(S), false);
  await r.advance(60_000);
  assert.ok(!r.c.processed.some((t) => t.startsWith("[resend]")));
});

test("[旧 review 53] 眠る直前に処理が済んだ知らせ（記録に在る）は、確かめ直して外し、起こす材料にならない。記録に無い物は残る", async () => {
  const r = makeRig();
  conv0(r);
  r.c.recordDelay = 10_000_000;
  r.d.submit(S, msg(1));
  await r.advance(500);
  r.c.records.get("c0")!.push({ text: "[messenger message from p]\nT1.", at: 0 }); // 眠る直前に記録に出た
  r.c.sleep();
  await r.d.settle(S);
  assert.equal(r.d.pendingCount(S), 0);
  const r2 = makeRig();
  conv0(r2);
  r2.d.submit(S, msg(1));
  await r2.advance(500);
  r2.c.sleep();
  await r2.d.settle(S);
  assert.equal(r2.d.pendingCount(S), 1);
});

test("不具合（中断の後）: 中断の後に端末から渡す message は前に中断の注記が付き、届いた事の照合が付けた文で働く。中断の後でない時は付けない", async () => {
  const r = makeRig();
  conv0(r);
  r.d.submit(S, msg(1)); // 中断の前は注記なし
  await r.advance(30_000);
  assert.ok(!r.c.processed.some((t) => t.includes("中断した作業は再開しない")));
  r.c.turn = { text: "user", endAt: r.c.now + 100_000 };
  r.c.changed = true;
  await r.advance(500);
  r.c.userAbort();
  r.d.submit(S, msg(2));
  await r.advance(120_000);
  const sent = r.c.processed.filter((t) => t.includes(tok(2)));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].startsWith(ABORT_PREFIX), sent[0]);
  assert.equal(r.d.pendingCount(S), 0); // 注記つきの文で届いたと確かめられた（再送されない）
  assert.equal(r.c.count(tok(2)), 1);
});

test("不具合（中断の後）: nudge の 1 行は、中断した作業を再開しないと書く", () => {
  assert.ok(NUDGE_TEXT.includes("中断した作業は再開しない"));
  assert.ok(NUDGE_TEXT.includes("列に在る知らせだけを処理する"));
});
