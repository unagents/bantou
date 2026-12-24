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
    assert.deepEqual(claudeCatalog.models.map((m) => [m.id, m.label, m.value]), [["sonnet", "Sonnet", "sonnet"], ["opus", "Opus", "opus"], ["haiku", "Haiku", "haiku"]]);
    assert.equal(claudeCatalog.recommendedModelId, "sonnet");
  });
  it("codex", () => {
    // packages/agent-plugin/codex/models.snapshot.json から生成した一覧（scripts/snapshot-models.mjs apply）
    assert.deepEqual(codexCatalog.models.map((m) => m.id), ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"]);
    assert.ok(codexCatalog.models.every((m) => m.value === m.id));
    assert.equal(codexCatalog.recommendedModelId, "gpt-6.3-astra");
  });
  it("select by id; other plugin refused", () => {
    assert.equal(resolveSelection({ id: "claude", catalog: claudeCatalog }, "claude", "opus"), "opus");
    assert.throws(() => resolveSelection({ id: "codex", catalog: codexCatalog }, "claude", "gpt-6.3-astra"), { code: "wrong_plugin" });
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
