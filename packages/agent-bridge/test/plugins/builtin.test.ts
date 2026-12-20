import assert from "node:assert/strict";
import { test } from "node:test";
import { createBuiltinRegistry } from "../../src/plugins/builtin.ts";

test("createBuiltinRegistry: 既定は claude と codex。include で外せる・jai は差し込みの時だけ", () => {
  assert.deepEqual(createBuiltinRegistry().ids(), ["claude", "codex"]);
  assert.deepEqual(createBuiltinRegistry({ include: { codex: false } }).ids(), ["claude"]);
  assert.equal(createBuiltinRegistry().manifest("codex").catalog?.recommendedModelId !== undefined, true);
});
