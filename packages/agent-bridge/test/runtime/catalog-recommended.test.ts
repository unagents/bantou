import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateCatalog } from "../../src/runtime/manifest.ts";

describe("validateCatalog recommendedModelId", () => {
  const models = [{ id: "a", label: "A", value: "va" }];
  it("rejects a catalog without recommendedModelId", () => {
    assert.throws(() => validateCatalog({ schemaVersion: 1, models }), { code: "invalid_manifest" });
  });
  it("rejects an empty recommendedModelId", () => {
    assert.throws(() => validateCatalog({ schemaVersion: 1, recommendedModelId: "", models }), { code: "invalid_manifest" });
  });
  it("rejects a recommendedModelId that is not in models", () => {
    assert.throws(() => validateCatalog({ schemaVersion: 1, recommendedModelId: "zzz", models }), { code: "invalid_manifest" });
  });
});
