/**
 * Claude の worker の結果が、切り替え（Issue #8）の前後で同じ事を守る。場面は helpers/worker-parity.ts。
 * 期待は、切り替える前の版（fixtures/worker-parity.json の capturedFrom）で取った答え。良くした場面だけ improved に今の答えと理由（why）を置く。
 * 決まり: 最後に決まった結果が勝つ。決まった後の close・abort・時間切れ・signal・exit では替えない。次の turn が始まったら、決めた物を捨てる。
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { capture, sceneNames } from "./helpers/worker-parity.ts";

type Fixture = { capturedFrom: string; develop: Record<string, unknown>; improved: Record<string, { why: string; expect: unknown }> };
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/worker-parity.json", import.meta.url)), "utf8")) as Fixture;
let got: Record<string, unknown> = {};
before(async () => { got = await capture(); });

test("場面と、切り替える前の答えが揃っている", () => {
  assert.deepEqual(sceneNames, Object.keys(fixture.develop));
  for (const [name, { why, expect }] of Object.entries(fixture.improved)) {
    assert.ok(why.length > 5, `${name}: 違う理由を書く`);
    assert.notDeepEqual(expect, fixture.develop[name], `${name}: 同じなら improved に置かない`);
  }
});

for (const name of sceneNames) {
  const better = fixture.improved[name];
  test(`${name}${better ? `（develop と違う: ${better.why}）` : ""}`, () => {
    assert.deepEqual(got[name], better ? better.expect : fixture.develop[name]);
  });
}
