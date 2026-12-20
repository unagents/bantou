import assert from "node:assert/strict";
import { test } from "node:test";
import { safeDetail } from "../../../src/plugins/claude/errors.js";

test("safeDetail: 秘密らしい文字列を伏せる・改行制御文字を除く・長さを切る・空と binary は undefined", () => {
  const t = safeDetail("model not found\nAPI_KEY=sk-ant-xyz123 token: abc Bearer eyJabc.def.ghi https://h/p?x=1 ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 \u001b[31mred\u001b[0m")!;
  assert.match(t, /^model not found /);
  assert.doesNotMatch(t, /sk-ant|abc |eyJ|https|ABCDEFGHIJ|[\n\u001b]/);
  assert.equal(safeDetail("x".repeat(500) + " tail")!.length <= 200, true);
  assert.equal(safeDetail("a ".repeat(300), 200, true)!.length <= 200, true);
  assert.equal(safeDetail(""), undefined);
  assert.equal(safeDetail(undefined), undefined);
  assert.equal(safeDetail("\u0000\u0001\u0002\u0003abc\u0004\u0005"), undefined);
  assert.equal(safeDetail("end of line only\n\n", 200, true), "end of line only");
});
