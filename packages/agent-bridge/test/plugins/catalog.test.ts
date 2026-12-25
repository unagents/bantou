import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resolveSelection } from "@agent-hand/bantou-agent-bridge/runtime/catalog";
import { claudeCatalog } from "../../src/plugins/claude/catalog.ts";
import { codexCatalog } from "../../src/plugins/codex/catalog.ts";
import { jaiCatalogFrom } from "../../src/plugins/jai/catalog.ts";

const SYNTH = { schemaVersion: 1, recommendedModelId: "synthetic-fixture-a", models: [{ id: "synthetic-fixture-a", label: "Synthetic A", value: "synthetic-fixture-value-a" }] };

describe("fixed catalogs", () => {
  it("claude", () => {
    // 版つきの実 ID の行は model-list.test.ts で見る。ここは通称・default の行（保存済みの値を解くために残す。#160）
    assert.deepEqual(claudeCatalog.models.filter((m) => !m.id.startsWith("claude-")).map((m) => [m.id, m.label, m.value]), [["sonnet", "Sonnet", "sonnet"], ["opus", "Opus", "opus"], ["haiku", "Haiku", "haiku"], ["fable", "Fable", "fable"], ["default", "Default", "default"]]);
    assert.equal(claudeCatalog.recommendedModelId, "sonnet");
  });
  it("codex", () => {
    assert.deepEqual(codexCatalog.models, [{ id: "gpt-5.4", label: "GPT-5.4", value: "gpt-5.4" }]);
    assert.equal(codexCatalog.recommendedModelId, "gpt-5.4");
  });
  it("select by id; other plugin refused", () => {
    assert.equal(resolveSelection({ id: "claude", catalog: claudeCatalog }, "claude", "opus"), "opus");
    assert.throws(() => resolveSelection({ id: "codex", catalog: codexCatalog }, "claude", "gpt-5.4"), { code: "wrong_plugin" });
  });
});

describe("jai", () => {
  it("no SDK -> null catalog; unselectable", () => {
    const c = jaiCatalogFrom(undefined);
    assert.equal(c, null);
    assert.throws(() => resolveSelection({ id: "jai", catalog: c }, "jai", "x"), { code: "catalog_unavailable" });
  });
  it("synthetic catalog", () => assert.equal(jaiCatalogFrom(SYNTH)?.models[0].id, "synthetic-fixture-a"));
  it("broken catalog throws", () => assert.throws(() => jaiCatalogFrom({ ...SYNTH, recommendedModelId: "nope" }), { code: "invalid_manifest" }));
  it("models.json は公開の成果物にも commit にも入らない（置き場の .jai-sdk は gitignore 済み）", () => {
    assert.ok(readFileSync(join(import.meta.dirname, "..", "..", "..", "..", ".gitignore"), "utf8").split("\n").includes("/.jai-sdk/"));
  });
});
