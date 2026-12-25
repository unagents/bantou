// #160: claude のモデルは固定の定義（models.json）だけ。選ぶ一覧は版つきの実 ID、通称・default は保存済みの値を解くためだけに残る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeCatalog } from "../../../src/plugins/claude/catalog.ts";
import { claudeModelChoices } from "../../../src/plugins/claude/model-list.ts";

const VERSIONED: [string, string][] = [
  ["claude-fable-5-2", "Fable 5.2"], ["claude-fable-5-1", "Fable 5.1"], ["claude-fable-5", "Fable 5"],
  ["claude-opus-5-6", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"], ["claude-opus-5", "Opus 5"],
  ["claude-opus-4-8", "Opus 4.8"], ["claude-opus-4-7", "Opus 4.7"], ["claude-opus-4-6", "Opus 4.6"],
  ["claude-sonnet-5-6", "Sonnet 5.6"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-sonnet-5", "Sonnet 5"], ["claude-sonnet-4-6", "Sonnet 4.6"],
  ["claude-haiku-5-5", "Haiku 5.5"], ["claude-haiku-4-5-20251001", "Haiku 4.5"],
];
const LEGACY = ["sonnet", "opus", "haiku", "fable", "default"];

test("選ぶ一覧: 版つきの実 ID の 15 件だけ。名称は Claude を付けず版つき。default・通称は出ない", () => {
  const c = claudeModelChoices(claudeCatalog);
  assert.deepEqual(c.models.map((m) => [m.id, m.label]), VERSIONED);
  for (const m of c.models) {
    assert.equal(m.value, m.id);
    assert.match(m.label, /^(Fable|Opus|Sonnet|Haiku) \d+(\.\d+)?$/);
    assert.ok(!LEGACY.includes(m.id));
  }
  assert.equal(c.recommendedModelId, null);
});

test("catalog: 通称・default の行は残る（保存済みの値を解ける）。値は id と同じ", () => {
  assert.deepEqual(claudeCatalog.models.map((m) => m.id), [...VERSIONED.map(([id]) => id), ...LEGACY]);
  for (const id of LEGACY) assert.equal(claudeCatalog.models.find((m) => m.id === id)!.value, id);
  assert.equal(claudeCatalog.recommendedModelId, "sonnet");
});

test("版つきの行が無い catalog: default を除いた行を出す（一覧を空にしない）", () => {
  const cat = { schemaVersion: 1 as const, recommendedModelId: "sonnet", models: ["default", "sonnet", "opus"].map((i) => ({ id: i, label: i, value: i })) };
  const c = claudeModelChoices(cat);
  assert.deepEqual(c.models.map((m) => m.id), ["sonnet", "opus"]);
  assert.equal(c.recommendedModelId, "sonnet");
});
