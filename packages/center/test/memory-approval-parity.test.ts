import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recordApproval, recordMemory } from "./helpers/memory-approval-scenarios.js";

// 外部記憶へ書く event（id・本文・順番）と承認の知らせ（文面・出し方）は、0.1.81 に同じ台本を流して取った列（fixtures/memory-approval-parity.json）と同じになる事。
// 作り直し: bun test/helpers/memory-approval-scenarios.ts <0.1.81 の packages/center/src> old test/fixtures/memory-approval-parity.json
const expected = JSON.parse(readFileSync(new URL("./fixtures/memory-approval-parity.json", import.meta.url), "utf8")) as Record<string, unknown>;
const srcRoot = fileURLToPath(new URL("../src", import.meta.url));

const actual = { ...(await recordMemory(srcRoot, "new")), ...(await recordApproval(srcRoot, "new")) };
for (const name of Object.keys(expected)) {
  test(`外部記憶・承認の知らせは 0.1.81 と同じ: ${name}`, () => {
    assert.deepEqual(actual[name], expected[name]);
  });
}
test("台本の数が同じ", () => assert.deepEqual(Object.keys(actual), Object.keys(expected)));
