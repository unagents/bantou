// 失敗が見える事の確かめ（#16）。必ず落ちる。確かめた後の commit で消す
import assert from "node:assert/strict";
import { test } from "node:test";

test("ci-probe: 必ず落ちる", () => {
  assert.equal("synthetic", "expected-failure");
});
