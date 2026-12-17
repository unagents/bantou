import assert from "node:assert/strict";
import test from "node:test";
import {
  agentProviderSchema,
  centerSettingsPatchSchema,
  composeAgentProvider,
  mergeSettings,
  projectSettingsPatchSchema,
  readCenterSettings,
  readSettings,
} from "../src/project-settings.js";

test("agentProvider: session・共通の更新は claude / jai / null / 省略だけを受ける", () => {
  for (const schema of [projectSettingsPatchSchema, centerSettingsPatchSchema]) {
    for (const agentProvider of ["claude", "jai", null]) {
      assert.deepEqual(schema.parse({ agentProvider }), { agentProvider });
    }
    assert.deepEqual(schema.parse({}), {});
    for (const agentProvider of ["", "JAI", "unknown", 1, false, [], {}]) {
      assert.equal(schema.safeParse({ agentProvider }).success, false);
    }
  }
  assert.equal(agentProviderSchema.safeParse(null).success, false);
});

test("agentProvider: 省略は保持、指定は置換、null は削除。元設定は変更しない", () => {
  const current = { agentProvider: "jai" as const, instructions: "keep", future: { x: 1 } };
  assert.deepEqual(mergeSettings(current, {}), current);
  assert.deepEqual(mergeSettings(current, { agentProvider: "claude" }), { ...current, agentProvider: "claude" });
  assert.deepEqual(mergeSettings(current, { agentProvider: null }), { instructions: "keep", future: { x: 1 } });
  assert.deepEqual(mergeSettings(undefined, { agentProvider: "jai" }), { agentProvider: "jai" });
  assert.equal(current.agentProvider, "jai");
});

test("agentProvider: 保存・読み取りで方式を保持する。既存設定へ既定値を書き足さない", () => {
  for (const read of [readSettings, readCenterSettings]) {
    assert.deepEqual(read({ agentProvider: "jai", instructions: "keep" }), { agentProvider: "jai", instructions: "keep" });
    assert.deepEqual(read({ instructions: "keep" }), { instructions: "keep" });
    assert.deepEqual(read({ agentProvider: "future-provider" }), { agentProvider: "future-provider" });
  }
});

test("agentProvider: session → 共通 → claude の優先順。削除すると共通へ戻る", () => {
  assert.equal(composeAgentProvider(undefined, undefined), "claude");
  assert.equal(composeAgentProvider({}, {}), "claude");
  assert.equal(composeAgentProvider({ agentProvider: "jai" }, undefined), "jai");
  assert.equal(composeAgentProvider(undefined, { agentProvider: "jai" }), "jai");
  assert.equal(composeAgentProvider({ agentProvider: "jai" }, { agentProvider: "claude" }), "claude");
  assert.equal(composeAgentProvider({ agentProvider: "claude" }, { agentProvider: "jai" }), "jai");
  const removed = mergeSettings({ agentProvider: "claude" }, { agentProvider: null });
  assert.equal(composeAgentProvider({ agentProvider: "jai" }, removed), "jai");
  assert.equal(composeAgentProvider(readSettings({ agentProvider: null }), readSettings({ agentProvider: null })), "claude");
});

test("agentProvider: 有効な優先値が不正なら暗黙の Claude fallback をしない", () => {
  assert.throws(() => composeAgentProvider(readSettings({ agentProvider: "unknown" }), {}));
  assert.throws(() => composeAgentProvider({ agentProvider: "claude" }, readSettings({ agentProvider: "unknown" })));
  assert.throws(() => composeAgentProvider(undefined, readSettings({ agentProvider: 1 })));
  assert.equal(composeAgentProvider(readSettings({ agentProvider: "unknown" }), { agentProvider: "jai" }), "jai");
});
