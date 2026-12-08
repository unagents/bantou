import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadMods } from "./helpers/lifecycle-mods.js";
import { lifecycleScenarios } from "./helpers/lifecycle-scenarios.js";

// 0.1.81（v0.1.81）の center に同じ台本を流して取った列（fixtures/lifecycle-parity.json）と同じ列になる事。
// 作り直し（0.1.81 の tree を展開して）: bun test/helpers/lifecycle-record.ts <0.1.81 の packages/center/src> old test/fixtures/lifecycle-parity.json
const expected = JSON.parse(readFileSync(new URL("./fixtures/lifecycle-parity.json", import.meta.url), "utf8")) as Record<string, unknown>;
const srcRoot = fileURLToPath(new URL("../src", import.meta.url));

for (const [name, fn] of Object.entries(lifecycleScenarios)) {
  test(`眠り・起動・引継ぎの列は 0.1.81 と同じ: ${name}`, async () => {
    const actual = await fn(await loadMods(srcRoot, "new"));
    assert.deepEqual(actual, expected[name]);
  });
}
