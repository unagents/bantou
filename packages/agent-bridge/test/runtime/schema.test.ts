import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRegistry, AgentRuntimeError } from "../../src/runtime/index.ts";
import { findUnsupportedKeyword, validateAgainstSchema } from "../../src/runtime/schema.ts";
import { dummyCli, testDeps } from "../../src/runtime/testing/index.ts";

describe("outputSchema keywords", () => {
  it("unsupported keywords are found, at any depth", () => {
    for (const k of ["anyOf", "oneOf", "allOf", "$ref", "pattern", "minLength", "minimum", "not", "format"]) {
      assert.ok(findUnsupportedKeyword({ type: "object", properties: { a: { type: "string", [k]: 1 } } }), k);
      assert.ok(findUnsupportedKeyword({ [k]: 1 }), k);
    }
    assert.ok(findUnsupportedKeyword({ type: "array", items: { anyOf: [] } }));
  });
  it("non-validating keywords pass", () => {
    assert.equal(findUnsupportedKeyword({ $schema: "x", title: "t", description: "d", default: 1, type: "object", properties: { a: { type: "string", description: "d" } }, required: ["a"], additionalProperties: false }), null);
  });
  it("start rejects an unsupported schema with invalid_request, accepts a plain one", () => {
    const p = dummyCli();
    const a = createRegistry([p]).create(p.manifest.id, testDeps());
    const req = (outputSchema: Record<string, unknown>) => ({ mode: "worker" as const, cwd: "/", profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "a" }, outputSchema });
    assert.throws(() => a.start(req({ type: "object", oneOf: [] }), new AbortController().signal), (e) => e instanceof AgentRuntimeError && e.code === "invalid_request");
    assert.doesNotThrow(() => a.start(req({ type: "object", title: "x" }), new AbortController().signal));
  });
  it("required looks at own properties only", () => {
    const schema = { type: "object", required: ["toString"] };
    assert.match(validateAgainstSchema({}, schema) ?? "", /required/);
    assert.equal(validateAgainstSchema({ toString: 1 }, schema), null);
    assert.equal(validateAgainstSchema({ constructor: 1 }, { type: "object", properties: { constructor: { type: "string" } } }) !== null, true);
  });
});
