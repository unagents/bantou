import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRegistry, guardHandle, validateManifest, AgentRuntimeError, type AgentHandle, type RuntimeEvent } from "../src/index.ts";
import { dummyCli, dummyManifest, dummySdk } from "../src/testing/index.ts";

describe("registry", () => {
  it("lists fixed plugins", () => {
    const r = createRegistry([dummyCli(), dummySdk()]);
    assert.deepEqual(r.ids(), ["dummy-cli", "dummy-sdk"]);
  });
  it("unknown id -> unknown_agent", () => {
    const r = createRegistry([dummyCli()]);
    assert.throws(() => r.manifest("x"), (e) => e instanceof AgentRuntimeError && e.code === "unknown_agent");
  });
  it("duplicate id -> duplicate_agent", () => {
    assert.throws(() => createRegistry([dummyCli(), dummyCli()]), { code: "duplicate_agent" });
  });
  it("schemaVersion mismatch -> schema_version_mismatch", () => {
    const p = dummyCli();
    (p.manifest as { schemaVersion: number }).schemaVersion = 2;
    assert.throws(() => createRegistry([p]), { code: "schema_version_mismatch" });
  });
  it("invalid manifest shapes", () => {
    assert.throws(() => validateManifest({ ...dummyManifest("a", "cli"), transport: "x" }), { code: "invalid_manifest" });
    const m = dummyManifest("a", "cli");
    assert.throws(() => validateManifest({ ...m, catalog: { ...m.catalog, recommendedModelId: "zz" } }), { code: "invalid_manifest" });
    const mod = (over: object) => validateManifest({ ...m, catalog: { ...m.catalog, ...over } });
    assert.throws(() => mod({ schemaVersion: 2 }), { code: "invalid_manifest" });
    const one = m.catalog!.models[0];
    assert.throws(() => mod({ models: [one, one] }), { code: "invalid_manifest" });
    assert.throws(() => mod({ models: [{ ...one, id: " " }] }), { code: "invalid_manifest" });
    assert.throws(() => mod({ models: [{ ...one, value: "" }] }), { code: "invalid_manifest" });
    assert.throws(() => mod({ models: [{ ...one, label: "" }] }), { code: "invalid_manifest" });
    assert.doesNotThrow(() => mod({}));
  });
});

