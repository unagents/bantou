// 本物の codex の 3 回目の確認の後に見つかった間違いの、小さい列（乱数の test で見つけた物）
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeRig } from "./fake-codex.js";

async function afterAbortRig() {
  const r = makeRig();
  r.c.delayFn = () => 100;
  r.d.submit(r.session, { from: "p", text: "T0." });
  await r.advance(1000);
  r.c.userAbort(); // T0 の turn の途中で利用者が中断する
  assert.equal(r.c.afterAbort, true);
  return r;
}

test("取りやめて入力欄に残った文は、利用者の次の発言で 1 回だけ処理される（預かりに戻して queue で入れ直さない）", async () => {
  const r = await afterAbortRig();
  r.c.cancelNext = true;
  r.d.submit(r.session, { from: "p", text: "T1." });
  await r.advance(60_000); // 残ったまま待機中が続く
  assert.equal(r.c.count("T1."), 0);
  r.c.userSpeak();
  await r.advance(400_000);
  assert.equal(r.c.count("T1."), 1);
  assert.deepEqual(r.c.violations, []);
});

test("中断の後の 2 分の書きかけで queue に入れた文は、書きかけが消えたら nudge で 1 回だけ処理される（端末へ入れ直さない）", async () => {
  const r = await afterAbortRig();
  r.c.type();
  r.d.submit(r.session, { from: "p", text: "T1." });
  await r.advance(130_000); // 2 分を過ぎて queue に入る
  assert.equal(r.c.count("T1."), 0);
  assert.equal(r.c.processed.includes("[bantou] 利用者が直前の作業を中断した。中断した作業は再開しない。列に在る知らせだけを処理する"), false, "書きかけの入力欄に nudge を送らない");
  r.c.eraseTyped();
  await r.advance(400_000);
  assert.equal(r.c.count("T1."), 1);
  assert.deepEqual(r.c.violations, []);
});

test("打って消した後は書きかけ無し: 端末へ 1 回で届く", async () => {
  const r = await afterAbortRig();
  r.c.type();
  await r.advance(500);
  r.c.eraseTyped();
  r.d.submit(r.session, { from: "p", text: "T1." });
  await r.advance(400_000);
  assert.equal(r.c.count("T1."), 1);
});
