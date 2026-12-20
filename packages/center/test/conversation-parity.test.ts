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
  test(`${name}${better ? `（develop と違う: ${better.why}）` : ""}`, async () => {
    assert.deepEqual(JSON.parse(JSON.stringify(await run())), better ? better.expect : fixture.develop[name]);
  });
}
