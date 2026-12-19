import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInstructionsOf, composeInstructions, mergeSettings, projectSettingsPatchSchema, readCenterSettings, readSettings, settingsIssues } from "../src/project-settings.js";

const noServerIssues = () => [];

test("agentInstructionsOf: id → 文。空の id・文字でない値・空文字は落とす。object でなければ空", () => {
  assert.deepEqual(agentInstructionsOf({ claude: "a", work: "b" }), { claude: "a", work: "b" });
  assert.deepEqual(agentInstructionsOf({ claude: "", work: 1, "": "x", ok: "y" }), { ok: "y" });
  assert.deepEqual(agentInstructionsOf(null), {});
  assert.deepEqual(agentInstructionsOf(["a"]), {});
  assert.deepEqual(agentInstructionsOf("a"), {});
});

test("mergeSettings agentInstructions: id ごとに足す・変える・消す。他の id・他の項目は変えない。空になれば項目ごと消す。元は変えない", () => {
  const cur = { instructions: "i", agentInstructions: { claude: "A", work: "B" } };
  assert.deepEqual(mergeSettings(cur, { agentInstructions: { codex: "C" } } as never), { instructions: "i", agentInstructions: { claude: "A", work: "B", codex: "C" } });
  assert.deepEqual(mergeSettings(cur, { agentInstructions: { work: "B2" } } as never), { instructions: "i", agentInstructions: { claude: "A", work: "B2" } });
  assert.deepEqual(mergeSettings(cur, { agentInstructions: { work: null } } as never), { instructions: "i", agentInstructions: { claude: "A" } });
  assert.deepEqual(mergeSettings(cur, { agentInstructions: { work: "" } } as never), { instructions: "i", agentInstructions: { claude: "A" } });
  assert.deepEqual(mergeSettings(cur, { agentInstructions: { claude: null, work: null } } as never), { instructions: "i" });
  assert.deepEqual(mergeSettings(cur, { agentInstructions: null } as never), { instructions: "i" });
  assert.deepEqual(mergeSettings(cur, { instructions: "j" }), { instructions: "j", agentInstructions: { claude: "A", work: "B" } });
  assert.deepEqual(mergeSettings(undefined, { agentInstructions: { claude: "A" } } as never), { agentInstructions: { claude: "A" } });
  assert.deepEqual(cur, { instructions: "i", agentInstructions: { claude: "A", work: "B" } });
});

test("readSettings は agentInstructions の壊れた値を落とす。readCenterSettings は項目ごと落とす（session の設定だけで持つ）", () => {
  assert.deepEqual(readSettings({ instructions: "i", agentInstructions: { claude: "A", bad: 1, empty: "" } }), { instructions: "i", agentInstructions: { claude: "A" } });
  assert.deepEqual(readSettings({ instructions: "i", agentInstructions: "x" }), { instructions: "i" });
  assert.deepEqual(readSettings({ instructions: "i", agentInstructions: {} }), { instructions: "i" });
  assert.deepEqual(readCenterSettings({ instructions: "i", agentInstructions: { claude: "A" } }), { instructions: "i" });
});

test("composeInstructions: 共通 → session → 今のエージェントの文 の順。他のエージェントの文は付けない。agentId が無ければ今まで通り", () => {
  const common = { instructions: "C" };
  const own = { instructions: "S", agentInstructions: { claude: "A-claude", work: "A-work" } };
  assert.equal(composeInstructions(common, own, "work"), "C\n\nS\n\nA-work");
  assert.equal(composeInstructions(common, own, "claude"), "C\n\nS\n\nA-claude");
  assert.equal(composeInstructions(common, own, "codex"), "C\n\nS");
  assert.equal(composeInstructions(common, own), "C\n\nS");
  assert.equal(composeInstructions(undefined, { agentInstructions: { work: "A-work" } }, "work"), "A-work");
  assert.equal(composeInstructions(common, undefined, "work"), "C");
  // 共通の設定に紛れた agentInstructions は使わない
  assert.equal(composeInstructions({ instructions: "C", agentInstructions: { work: "X" } }, { instructions: "S" }, "work"), "C\n\nS");
});

test("settingsIssues: agentInstructions は session の設定でだけ書ける（共通への null は通す）", () => {
  assert.deepEqual(settingsIssues({ agentInstructions: { work: "A" } }, "session", noServerIssues), []);
  assert.deepEqual(settingsIssues({ agentInstructions: { work: "A" } }, "common", noServerIssues), ["agentInstructions は session の設定でだけ書ける"]);
  assert.deepEqual(settingsIssues({ agentInstructions: null }, "common", noServerIssues), []);
});

test("projectSettingsPatchSchema: agentInstructions は id → 文（null 可）。長すぎる文・空の id は拒む", () => {
  assert.ok(projectSettingsPatchSchema.safeParse({ agentInstructions: { work: "A", claude: null } }).success);
  assert.ok(projectSettingsPatchSchema.safeParse({ agentInstructions: null }).success);
  assert.ok(projectSettingsPatchSchema.safeParse({ agentInstructions: { work: "a".repeat(16_000) } }).success);
  assert.ok(!projectSettingsPatchSchema.safeParse({ agentInstructions: { work: "a".repeat(16_001) } }).success);
  assert.ok(!projectSettingsPatchSchema.safeParse({ agentInstructions: { "": "A" } }).success);
  assert.ok(!projectSettingsPatchSchema.safeParse({ agentInstructions: { work: 1 } }).success);
  assert.ok(!projectSettingsPatchSchema.safeParse({ agentInstructions: "A" }).success);
});
