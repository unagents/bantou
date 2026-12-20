/** turn の id の当てはめ: 始まりの知らせ・終わりの知らせ・turn/start の答えが、どの順で来ても、今の turn と発言の相手を取り違えない。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { openRun, settle, watch } from "./helpers/manual-app-server.ts";

/** host に出た turn の終わり（center はここで道具の枠を閉じる） */
const ends = (t: { seen: { kind: string; result?: unknown }[] }) => t.seen.flatMap((e) => (e.kind === "turn_end" ? [e.result] : []));

/** 追加の発言 2 つが終わった turn への追加として断られ、同時に送り直された所（どちらも turn/start の答えを待つ） */
async function resent() {
  const t = await openRun();
  const p = await t.working();
  const m1 = watch(t.h.send({ text: "m1" })); const m2 = watch(t.h.send({ text: "m2" })); await settle();
  p.completed("tu-0"); p.call("steer:m1").refuse(); p.call("steer:m2").refuse(); await settle();
  assert.deepEqual(p.names(), ["start:zero", "steer:m1", "steer:m2", "start:m1", "start:m2"]);
  return { t, p, m1, m2 };
}

test("答えで分かった今の turn の、始まりの知らせが後から来ても、まだ答えの無い次の発言に当てない", async () => {
  const { t, p } = await resent();
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  p.started("tu-1"); await settle();
  // m2 の turn はまだ分からない。ここで tu-1 と取り違えると、次の発言が m2 の答えを待たずに tu-1 への追加になる
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([next.r, p.names().at(-1)], ["待ち", "start:m2"]);
  p.completed("tu-1"); p.started("tu-2"); await settle();
  assert.equal(p.call("steer:next").params.expectedTurnId, "tu-2");
  assert.equal(next.r, "渡した");
  await t.h.close();
});

test("同時に送り直した 2 つの答えが来た後の、始まりの知らせは、どの発言にも当てない。次の発言は余計に待たない", async () => {
  const { t, p, m1, m2 } = await resent();
  p.call("start:m1").ok({ turn: { id: "tu-1" } }); p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  p.started("tu-1"); p.completed("tu-1"); p.started("tu-2"); await settle();
  const next = watch(t.h.send({ text: "next" })); await settle();
  assert.deepEqual([m1.started, m2.started, next.r], ["始まった", "始まった", "渡した"]);
  assert.equal(p.call("steer:next").params.expectedTurnId, "tu-2");
  await t.h.close();
});

test("同時に送り直した 2 つの答えが逆の順（m2 が先）で来ても、2 つ目の turn の終わりは host に届く", async () => {
  const { t, p } = await resent();
  p.call("start:m2").ok({ turn: { id: "tu-2" } }); await settle();
  p.started("tu-1"); p.call("start:m1").ok({ turn: { id: "tu-1" } }); await settle();
  p.completed("tu-1"); await settle();
  assert.equal(t.states().at(-1), "idle");
  // 答えで id が分かっただけの tu-2 は、tu-1 が始まっても終わっていない。始まりの知らせで作業中に戻る（m2 の turn なので cause は付けない）
  p.started("tu-2"); await settle();
  assert.deepEqual(t.seen.filter((e) => e.kind === "status").at(-1), { kind: "status", state: "running" });
  p.completed("tu-2"); await settle();
  assert.deepEqual([ends(t), t.states().at(-1)], [["success", "success", "success"], "idle"]);
  await t.h.close();
});

test("終わった turn の始まりの知らせが遅れて来ても、作業中に戻らず、次の発言にも当てない", async () => {
  const t = await openRun();
  void t.h.send({ text: "a" }); await settle();
  const p = t.p;
  p.call("start:a").ok({ turn: { id: "tu-1" } }); p.completed("tu-1"); p.started("tu-1"); await settle();
  assert.deepEqual(t.states(), ["idle", "running", "idle"]);
  void t.h.send({ text: "b" }); await settle();
  p.started("tu-1"); const c = watch(t.h.send({ text: "c" })); await settle();
  assert.deepEqual([c.r, p.names()], ["待ち", ["start:a", "start:b"]]);
  p.started("tu-2"); await settle();
  assert.equal(p.call("steer:c").params.expectedTurnId, "tu-2");
  await t.h.close();
});

test("次の turn が始まった後に、前の turn の終わりが遅れて来ても、今の turn を終わりにしない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-1"); p.completed("tu-0"); await settle();
  assert.deepEqual(t.states(), ["idle", "running"]);
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-1").ok(); await stop;
  await t.h.close();
});

test("次の turn が始まった後に来た、前の turn の遅れた終わりで、host に turn の終わりを出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.started("tu-1"); p.completed("tu-0"); await settle();
  assert.deepEqual(ends(t), []);
  p.completed("tu-1"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle"]]);
  await t.h.close();
});

test("終わった turn の終わりが、次の turn の間にもう 1 度来ても、host に turn の終わりを出さず、今の turn も終わりにしない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.completed("tu-0"); await settle();
  void t.h.send({ text: "next" }); await settle();
  p.call("start:next").ok({ turn: { id: "tu-1" } }); p.started("tu-1"); await settle();
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle", "running"]]);
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("次の発言の turn の id が分かる前に、終わった turn の終わりがもう 1 度来ても、待機に戻さず、turn の終わりも出さない", async () => {
  const t = await openRun();
  const p = await t.working();
  p.completed("tu-0"); await settle();
  void t.h.send({ text: "next" }); await settle();
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle", "running"]]);
  p.call("start:next").ok({ turn: { id: "tu-1" } }); await settle();
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("知らない turn の終わりで、host に turn の終わりを出さず、今の turn も終わりにしない（待機中も）", async () => {
  const t = await openRun();
  t.p.completed("tu-x"); await settle();
  assert.deepEqual([ends(t), t.states()], [[], ["idle"]]);
  const p = await t.working();
  p.completed("tu-y"); await settle();
  assert.deepEqual([ends(t), t.states()], [[], ["idle", "running"]]);
  p.completed("tu-0"); await settle();
  assert.deepEqual([ends(t), t.states()], [["success"], ["idle", "running", "idle"]]);
  await t.h.close();
});

test("相手が自分で始めた turn の知らせを先に当てても、turn/start の答えが来たら、答えの id に直す", async () => {
  const t = await openRun();
  void t.h.send({ text: "a" }); await settle();
  const p = t.p;
  p.started("tu-self"); p.completed("tu-self"); await settle();
  p.call("start:a").ok({ turn: { id: "tu-1" } }); p.started("tu-1"); await settle();
  const more = watch(t.h.send({ text: "more" })); await settle();
  assert.deepEqual([more.r, p.call("steer:more").params.expectedTurnId], ["渡した", "tu-1"]);
  await t.h.close();
});

test("答えより先に終わった turn を、遅れた答えで今の turn に戻さない（始まりの知らせが在る時も、無い時も）", async () => {
  for (const told of [true, false]) {
    const t = await openRun();
    void t.h.send({ text: "a" }); await settle();
    const p = t.p;
    if (told) p.started("tu-1");
    p.completed("tu-1"); await settle();
    void t.h.send({ text: "b" }); await settle(); // 始まりの知らせが無い時は、a の答えを待つ
    p.call("start:a").ok({ turn: { id: "tu-1" } }); await settle();
    assert.ok(p.names().includes("start:b"), `${told}: ${p.names().join()}`);
    await assert.rejects(t.h.interrupt(), { code: "turn_starting" }, `${told}: 中断を、終わった turn へ向けない`);
    const c = watch(t.h.send({ text: "c" })); await settle();
    assert.equal(c.r, "待ち", `${told}: 終わった turn への追加にしない`);
    p.started("tu-2"); await settle();
    assert.equal(p.call("steer:c").params.expectedTurnId, "tu-2");
    await t.h.close();
  }
});

test("動いている turn が在る間の turn/start の失敗で、待機に戻さない", async () => {
  const t = await openRun();
  const p = await t.working();
  const m1 = watch(t.h.send({ text: "m1" })); await settle();
  p.call("steer:m1").refuse(); await settle(); // 断られたが、tu-0 はまだ動いている
  p.call("start:m1").refuse(-32000, "boom"); await settle();
  assert.deepEqual([m1.started, t.states()], ["boom", ["idle", "running"]]);
  const stop = t.h.interrupt(); await settle();
  p.call("interrupt:tu-0").ok(); await stop;
  await t.h.close();
});

test("同時に送り直した 2 つのうち 1 つが失敗しても、残りが始まるまで待機に戻さない", async () => {
  const { t, p } = await resent();
  const before = t.states().length;
  p.call("start:m1").refuse(-32000, "boom"); await settle();
  assert.deepEqual(t.states().slice(before), []);
  p.call("start:m2").refuse(-32000, "boom"); await settle();
  assert.deepEqual(t.states().slice(before), ["idle"]);
  await t.h.close();
});
