import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createWiredUsageTracker } from "./helpers/usage-tracker.js";
import { runUsageScenario, usageScenarios } from "./helpers/usage-scenarios.js";

const expected = JSON.parse(readFileSync(new URL("./fixtures/usage-parity.json", import.meta.url), "utf8")) as Record<string, unknown>;

for (const model of [undefined, "opus[1m]"]) {
  for (const [name, ops] of Object.entries(usageScenarios)) {
    test(`使用量の通知と値は 0.1.81 と同じ列: ${name}${model ? ` (${model})` : ""}`, async () => {
      assert.deepEqual(await runUsageScenario(createWiredUsageTracker, ops, model), expected[`${name}|${model ?? ""}`]);
    });
  }
}
