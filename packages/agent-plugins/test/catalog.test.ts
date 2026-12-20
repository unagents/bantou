import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resolveSelection } from "@agent-hand/bantou-agent-runtime/catalog";
import { claudeCatalog } from "../src/claude/catalog.ts";
import { codexCatalog } from "../src/codex/catalog.ts";
import { jaiCatalogFrom } from "../src/jai/catalog.ts";
import { buildJaiModels, JAI_GITIGNORE_LINE } from "../scripts/build-jai-models.ts";

const SYNTH = { schemaVersion: 1, recommendedModelId: "synthetic-fixture-a", models: [{ id: "synthetic-fixture-a", label: "Synthetic A", value: "synthetic-fixture-value-a" }] };

describe("fixed catalogs", () => {
  it("claude", () => {
    assert.deepEqual(claudeCatalog.models.map((m) => [m.id, m.label, m.value]), [["sonnet", "Sonnet", "sonnet"], ["opus", "Opus", "opus"], ["haiku", "Haiku", "haiku"]]);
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
  it("build script: skipped / built / broken", () => {
    const d = mkdtempSync(join(tmpdir(), "jai-synth-"));
    try {
      const out = join(d, "models.json");
      assert.equal(buildJaiModels(undefined, out), "skipped");
      assert.equal(buildJaiModels(join(d, "none"), out), "skipped");
      writeFileSync(join(d, "model-catalog.json"), JSON.stringify(SYNTH));
      assert.equal(buildJaiModels(d, out), "built");
      assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), SYNTH);
      writeFileSync(join(d, "model-catalog.json"), JSON.stringify({ ...SYNTH, models: [] }));
      assert.throws(() => buildJaiModels(d, out), { code: "invalid_manifest" });
      assert.equal(buildJaiModels(undefined, out), "skipped");
      assert.ok(!existsSync(out));
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  it("generated file is gitignored", () => {
    assert.ok(readFileSync(join(import.meta.dirname, "..", "..", "..", ".gitignore"), "utf8").split("\n").includes(JAI_GITIGNORE_LINE));
  });
});
