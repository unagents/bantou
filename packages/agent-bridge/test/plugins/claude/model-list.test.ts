// #160: claude の initialize の models から catalog を作る純関数。
import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCatalog } from "../../../src/plugins/claude/catalog.ts";
import { claudeCatalogFromInitialize, claudeModelsFromInitialize } from "../../../src/plugins/claude/model-list.ts";
import { validateCatalog } from "../../../src/runtime/manifest.ts";

/** 実測（claude 2.1.357）の形をまねた行。alias 5 件と full name（overflow）。 */
const LIVE = [
  { value: "default", resolvedModel: "claude-x-1", displayName: "Default (recommended)", description: "d" },
  { value: "opus", resolvedModel: "claude-o-1", displayName: "Opus", description: "d" },
  { value: "fable", resolvedModel: "claude-f-1", displayName: "Fable", description: "d" },
  { value: "sonnet", resolvedModel: "claude-s-1", displayName: "Sonnet", description: "d" },
  { value: "haiku", resolvedModel: "claude-h-1", displayName: "Haiku", description: "d" },
  { value: "claude-o-1[1m]", resolvedModel: "claude-o-1[1m]", displayName: "Opus 1 (1M context)", description: "d", overflow: true },
  { value: "claude-f-1", resolvedModel: "claude-f-1", displayName: "Fable 1", description: "d", overflow: true },
];

const logger = () => {
  const lines: string[] = [];
  return { lines, warn: (m: string) => void lines.push(m) };
};

test("取得元の行を取得元の順で全部出す（固定の 3 行に絞らない）", () => {
  const log = logger();
  const r = claudeCatalogFromInitialize(LIVE, { logger: log });
  assert.equal(r.fromSource, true);
  assert.deepEqual(r.catalog.models.map((m) => m.id), ["default", "opus", "fable", "sonnet", "haiku", "claude-o-1[1m]", "claude-f-1"]);
  assert.deepEqual(r.catalog.models.map((m) => m.value), r.catalog.models.map((m) => m.id));
  assert.deepEqual(r.catalog.models.map((m) => m.label), ["Default (recommended)", "Opus", "Fable", "Sonnet", "Haiku", "Opus 1 (1M context)", "Fable 1"]);
  assert.equal(r.catalog.recommendedModelId, "sonnet");
  assert.deepEqual(log.lines, []);
  assert.doesNotThrow(() => validateCatalog(r.catalog));
});

test("固定の行で取得元に無い物は後ろへ残る（保存済みの id を壊さない）", () => {
  const r = claudeCatalogFromInitialize([{ value: "fable", displayName: "Fable" }, { value: "sonnet", displayName: "Sonnet 9" }]);
  assert.deepEqual(r.catalog.models.map((m) => [m.id, m.label, m.value]), [["fable", "Fable", "fable"], ["sonnet", "Sonnet 9", "sonnet"], ["opus", "Opus", "opus"], ["haiku", "Haiku", "haiku"]]);
  assert.equal(r.catalog.recommendedModelId, "sonnet");
});

test("配列でない・空・使える行が 0 → 固定をそのまま返す（fromSource は false）", () => {
  for (const v of [undefined, null, {}, "x", [], [null, 1, [], {}, { value: "" }, { value: "a b" }]]) {
    const log = logger();
    const r = claudeCatalogFromInitialize(v, { logger: log });
    assert.equal(r.fromSource, false);
    assert.equal(r.catalog, claudeCatalog);
  }
});

test("決まりに合わない行・重複は理由を出して捨て、残りは使う", () => {
  const log = logger();
  const rows = claudeModelsFromInitialize([
    { value: "opus", displayName: "Opus" },
    { value: "bad value", displayName: "x" },
    { value: "opus", displayName: "Opus again" },
    { value: "ctl", displayName: "a\u0007b" },
    { value: "long", displayName: "x".repeat(101) },
    { value: 3 },
    "sonnet",
    { value: "nolabel" },
    { value: "blank", displayName: "  " },
    { value: "trim", displayName: " Trim " },
  ], log);
  assert.deepEqual(rows, [
    { id: "opus", label: "Opus", value: "opus" },
    { id: "nolabel", label: "nolabel", value: "nolabel" },
    { id: "blank", label: "blank", value: "blank" },
    { id: "trim", label: "Trim", value: "trim" },
  ]);
  assert.equal(log.lines.length, 6);
  assert.ok(log.lines.every((l) => l.startsWith("claude models: dropped row: ")));
  assert.ok(log.lines.some((l) => l.includes("duplicate value")));
  // log に本文の空白・制御文字を出さない
  assert.ok(log.lines.every((l) => !/[\u0000-\u001f]/.test(l)));
});

test("固定の行と id・value の片方だけが重なる取得元の行は捨てる（固定を優先）", () => {
  const fixed = validateCatalog({ schemaVersion: 1, recommendedModelId: "best", models: [{ id: "best", label: "Best", value: "claude-b-1" }] });
  const log = logger();
  const r = claudeCatalogFromInitialize([{ value: "claude-b-1", displayName: "B 1" }, { value: "best", displayName: "Best alias" }, { value: "other", displayName: "Other" }], { fixed, logger: log });
  assert.deepEqual(r.catalog.models.map((m) => [m.id, m.value]), [["other", "other"], ["best", "claude-b-1"]]);
  assert.equal(r.catalog.recommendedModelId, "best");
  assert.equal(log.lines.filter((l) => l.includes("collides with a fixed model")).length, 2);
});

test("入力を書き換えない。返す catalog は freeze 済み", () => {
  const input = JSON.parse(JSON.stringify(LIVE));
  const r = claudeCatalogFromInitialize(input);
  assert.deepEqual(input, LIVE);
  assert.ok(Object.isFrozen(r.catalog) && Object.isFrozen(r.catalog.models));
});
