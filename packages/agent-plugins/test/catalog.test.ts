import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resolveSelection } from "@agent-hand/bantou-agent-runtime/catalog";
import { claudeCatalog } from "../src/claude/catalog.ts";
import { codexCatalog } from "../src/codex/catalog.ts";
import { validateCatalog } from "@agent-hand/bantou-agent-runtime/manifest";
import { jaiCatalogFrom } from "../src/jai/catalog.ts";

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
  it("jai-sdk.mjs の validateCatalog は agent-runtime の validateCatalog と同じ入力で同じ判定（一覧を作る検証は 1 つ）", async () => {
    // @ts-expect-error 単独で動く .mjs（型なし）
    const { validateCatalog: scriptValidate } = await import("../../../scripts/jai-sdk.mjs");
    const m = SYNTH.models[0];
    const table: unknown[] = [
      SYNTH, null, [], "x", {}, { ...SYNTH, schemaVersion: 2 }, { ...SYNTH, models: {} }, { ...SYNTH, models: [] },
      { ...SYNTH, models: [null] }, { ...SYNTH, recommendedModelId: "nope" }, { ...SYNTH, recommendedModelId: 1 },
      { ...SYNTH, models: [{ ...m, id: " a" }] }, { ...SYNTH, models: [{ ...m, id: "a b" }] }, { ...SYNTH, models: [{ ...m, id: "" }] },
      { ...SYNTH, models: [{ ...m, label: "A\nB" }] }, { ...SYNTH, models: [{ ...m, label: " A" }] }, { ...SYNTH, models: [{ ...m, label: "x".repeat(101) }] },
      { ...SYNTH, models: [{ ...m, value: "v".repeat(201) }] }, { ...SYNTH, models: [{ ...m, value: "-v" }] }, { ...SYNTH, models: [{ ...m, value: 1 }] },
      { ...SYNTH, models: [m, { ...m, value: "other" }] }, { ...SYNTH, models: [m, { ...m, id: "other" }] },
      { ...SYNTH, models: [m, { id: "b", label: "B", value: "vb" }] },
    ];
    for (const c of table) {
      let a = "ok", b = "ok";
      try { validateCatalog(c); } catch { a = "bad"; }
      try { scriptValidate(c); } catch { b = "bad"; }
      assert.equal(b, a, JSON.stringify(c).slice(0, 80));
    }
    assert.deepEqual(scriptValidate(SYNTH), validateCatalog(SYNTH));
  });
  it("models.json は公開の成果物にも commit にも入らない（置き場の .jai-sdk は gitignore 済み）", () => {
    assert.ok(readFileSync(join(import.meta.dirname, "..", "..", "..", ".gitignore"), "utf8").split("\n").includes("/.jai-sdk/"));
  });
});
