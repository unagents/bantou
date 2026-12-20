import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRegistry, guardHandle, validateManifest, AgentRuntimeError, type AgentHandle, type RuntimeEvent } from "../src/index.ts";
import { dummyCli, dummyManifest, dummySdk, testDeps } from "../src/testing/index.ts";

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


describe("manifest is copied and frozen", () => {
  it("changing the plugin's manifest after registration changes nothing the registry or guard use", () => {
    const p = dummyCli();
    const r = createRegistry([p]);
    (p.manifest as { id: string }).id = "hacked";
    p.manifest.capabilities.worker = false;
    p.manifest.catalog!.models[0].value = "x";
    assert.equal(r.manifest("dummy-cli").capabilities.worker, true);
    assert.equal(r.manifest("dummy-cli").catalog!.models[0].value, "m1");
    assert.ok(Object.isFrozen(r.manifest("dummy-cli")) && Object.isFrozen(r.manifest("dummy-cli").capabilities) && Object.isFrozen(r.manifest("dummy-cli").catalog!.models[0]));
    assert.throws(() => { (r.manifest("dummy-cli").capabilities as { worker: boolean }).worker = false; }, TypeError);
    const inst = r.create("dummy-cli", testDeps());
    assert.doesNotThrow(() => inst.start({ mode: "worker", cwd: "/", profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "a" } }, new AbortController().signal));
  });
  it("capabilities / catalog / fields that exist only by inheritance are rejected", () => {
    const m = dummyManifest("a", "cli");
    const inheritedCaps = Object.create(m.capabilities);
    assert.throws(() => validateManifest({ ...m, capabilities: inheritedCaps }), { code: "invalid_manifest" });
    const inheritedManifest = Object.create(m);
    assert.throws(() => validateManifest(inheritedManifest), { code: "schema_version_mismatch" });
    assert.throws(() => validateManifest({ ...m, catalog: Object.create(m.catalog) }), { code: "invalid_manifest" });
  });
  it("bad plugin entries give typed errors", () => {
    for (const bad of [null, undefined, 1, {}, { manifest: null }, { manifest: dummyManifest("a", "cli") }]) {
      assert.throws(() => createRegistry([bad as never]), (e) => e instanceof AgentRuntimeError && ["invalid_manifest", "schema_version_mismatch"].includes(e.code), String(bad));
    }
  });
});
