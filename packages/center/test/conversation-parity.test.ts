/**
 * 会話の管理の切り替え（Issue #8）の前後で、利用者に見える動きが同じ事を守る。台本は helpers/conversation-parity.ts。
 * 期待は、切り替える前の版（fixtures/conversation-parity.json の capturedFrom）で取った答え。
 * 今の版で良くした場面だけ improved に今の答えを置き、why にその理由を書く（develop と同じに戻したら improved から外す）。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanup, scenarios } from "./helpers/conversation-parity.js";

type Fixture = { capturedFrom: string; develop: Record<string, unknown>; improved: Record<string, { why: string; expect: unknown }> };
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/conversation-parity.json", import.meta.url)), "utf8")) as Fixture;
/** まだ直していない場面（直す commit で外す） */
const LATER = new Set<string>([
  "B1 2 回落ちる",
  "B2 起こし直しの子が initialize の前に落ちる",
  "B3 最初の起動で落ちる",
  "B4 resume の起動で毎回落ちる",
  "B5 resume の起動が 1 回目だけ落ちる",
  "C2 同じ tick で送って中断する",
  "C3 画像つきで送ってすぐ中断する",
  "C4 画像つきで送ってすぐ止める",
  "C7 入力口が壊れている",
  "C8 同じ tick でモデルを変えて送り、また変える",
  "D1 承認を待つ間に止める",
  "D2 承認を待つ間に落ちる",
  "D4 道具の行と同じ塊で来た問い",
  "E1 作業中に止め、止まる前に turn が終わる",
  "F1 実行 file が裸の名前",
  "F2 Claude の起動の引数・env・止める段",
  "G1 Codex 続けて 4 つ送る",
  "G2 Codex 2 回落ちる",
  "G3 Codex 中断した次の turn で落ちる",
  "G4 Codex 追加の発言がはっきり断られる",
  "G6 Codex の起動の引数・env・止める段",
  "G7 Codex 最初の発言の答えの前の入力",
  "G8 Codex の起動の失敗",
  "N claude 起動の失敗",
  "N claude 起動の失敗の間に止める",
  "N claude 起こし直しの失敗",
  "N claude 起こし直しの失敗の間に止める",
  "N codex 起動の失敗",
  "N codex 起動の失敗の間に止める",
  "N codex 起こし直しの失敗",
  "N codex 起こし直しの失敗の間に止める",
  "N 一時チャットが途中で落ちる",
  "T1 Claude の initialize の答えが来ない",
  "T2 Codex の initialize 2 秒 + thread/resume 29 秒"
]);
after(cleanup);

test("台本と、切り替える前の答えの場面が揃っている", () => {
  assert.deepEqual(Object.keys(scenarios), Object.keys(fixture.develop));
  for (const [name, { why, expect }] of Object.entries(fixture.improved)) {
    assert.ok(name in scenarios, name);
    assert.ok(why.length > 5, `${name}: 違う理由を書く`);
    assert.notDeepEqual(expect, fixture.develop[name], `${name}: 同じなら improved に置かない`);
  }
});

for (const [name, run] of Object.entries(scenarios)) {
  const better = fixture.improved[name];
  test(`${name}${better ? `（develop と違う: ${better.why}）` : ""}`, { skip: LATER.has(name) }, async () => {
    assert.deepEqual(JSON.parse(JSON.stringify(await run())), better ? better.expect : fixture.develop[name]);
  });
}
