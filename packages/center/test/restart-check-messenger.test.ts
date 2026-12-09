/** app 再起動後の状況確認: 知らせを center が受けて会話に入れる部品（messenger: stand-in）には「未読を読む」を頼まない。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRestartChecker, RESTART_CHECK_TEXT, RESTART_CHECK_TEXT_STAND_IN } from "../src/restart-check.js";

const make = (messenger: (s: string) => "in-session" | "stand-in" | undefined) =>
  createRestartChecker({ resessionPending: () => false, log: () => {}, messenger });

test("stand-in の部品: 未読を読む項が無く、知らせは会話に届くと伝える。1 行", () => {
  const run = make(() => "stand-in").prepare("s1")!;
  assert.equal(run.prompt, RESTART_CHECK_TEXT_STAND_IN);
  assert.ok(!run.prompt.includes("未読の知らせ（messenger）を読む"));
  assert.ok(run.prompt.includes("会話に"));
  assert.ok(!run.prompt.includes("\n"));
});

test("in-session の部品・部品が分からない時は今の文のまま（1 文字も変えない）", () => {
  assert.equal(make(() => "in-session").prepare("s1")!.prompt, RESTART_CHECK_TEXT);
  assert.equal(make(() => undefined).prepare("s1")!.prompt, RESTART_CHECK_TEXT);
  assert.equal(
    RESTART_CHECK_TEXT,
    "[bantou] app が再起動した（center が起動し直した。会話の続きとは限らない）。状況を一度確かめる。1) system 指示の [始める時] の順に記録を読む。2) remote_list と task_status で remote・task の状態を見る。3) 未読の知らせ（messenger）を読む。止まっている物・届いた結果があれば続きを進める。無ければ短く状態を報告して待つ。",
  );
});

test("stand-in でも承認の添え書きは後ろに 1 行で足す", () => {
  const c = createRestartChecker({ resessionPending: () => false, log: () => {}, messenger: () => "stand-in", suffix: () => ({ text: "A\nB", sent: () => {} }) });
  assert.equal(c.prepare("s1")!.prompt, `${RESTART_CHECK_TEXT_STAND_IN} A B`);
});
