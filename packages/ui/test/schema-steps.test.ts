import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parse } from "yaml";
import { editSchemaStep, schemaStepsOf } from "../composables/schemaSteps";

const source = `# custom schema
name: custom
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    instruction: |
      First line
      Second line
    requires: []
    extension:
      keep: true
  - id: design
    generates: design.md
    requires: [proposal]
apply:
  requires: [design]
  instruction: Keep this too
`;

describe("schema steps", () => {
  test("reading extracts each artifact without changing the source", () => {
    const result = schemaStepsOf(source);
    assert.equal(result.error, null);
    assert.equal(result.steps.length, 2);
    assert.deepEqual(result.steps.map((text) => parse(text)), parse(source).artifacts);
    assert.ok(source.startsWith("# custom schema\n"));
  });
  test("replacing one step preserves other steps and unrelated fields", () => {
    const before = parse(source);
    const next = editSchemaStep(source, { type: "replace", index: 0, text: "id: proposal\ngenerates: changed.md\nrequires: []\ncustom: [a, b]\n" });
    const after = parse(next);
    assert.deepEqual(after.artifacts[0], { id: "proposal", generates: "changed.md", requires: [], custom: ["a", "b"] });
    assert.deepEqual(after.artifacts[1], before.artifacts[1]);
    assert.deepEqual(after.apply, before.apply);
    assert.equal(after.name, before.name);
    assert.equal(after.version, before.version);
    assert.ok(next.includes("# custom schema"));
  });
  test("adding chooses an unused id and preserves existing artifacts", () => {
    const initial = "artifacts:\n  - id: step-2\n";
    const after = parse(editSchemaStep(initial, { type: "add" }));
    assert.equal(after.artifacts.length, 2);
    assert.equal(after.artifacts[0].id, "step-2");
    assert.equal(after.artifacts[1].id, "step-3");
    assert.deepEqual(after.artifacts[1].requires, []);
  });
  test("empty schemas and schemas without artifacts can receive their first step", () => {
    for (const text of ["", "# empty\n", "name: custom\n"]) {
      assert.deepEqual(schemaStepsOf(text), { steps: [], error: null });
      assert.equal(parse(editSchemaStep(text, { type: "add" })).artifacts[0].id, "step-1");
    }
  });
  test("remove and move affect only the requested order, not requires or other content", () => {
    const before = parse(source);
    const moved = parse(editSchemaStep(source, { type: "move", index: 1, to: 0 }));
    assert.deepEqual(moved.artifacts, [before.artifacts[1], before.artifacts[0]]);
    assert.deepEqual(moved.apply, before.apply);
    const removed = parse(editSchemaStep(source, { type: "remove", index: 0 }));
    assert.deepEqual(removed.artifacts, [before.artifacts[1]]);
    assert.deepEqual(removed.apply, before.apply);
  });
  test("unreadable YAML and unsupported roots report a display error without altering text", () => {
    for (const text of ["{oops", "name: [", "text", "[]", "artifacts: {}\n"]) {
      const result = schemaStepsOf(text);
      assert.equal(result.steps.length, 0);
      assert.ok(result.error, text);
      assert.throws(() => editSchemaStep(text, { type: "add" }));
    }
  });
  test("invalid replacements and indexes throw rather than replacing content", () => {
    for (const text of ["{oops", "", "[]", "plain text"]) {
      assert.throws(() => editSchemaStep(source, { type: "replace", index: 0, text }));
    }
    assert.throws(() => editSchemaStep(source, { type: "remove", index: -1 }));
    assert.throws(() => editSchemaStep(source, { type: "replace", index: 20, text: "id: x" }));
    assert.throws(() => editSchemaStep(source, { type: "move", index: 0, to: 20 }));
  });
});
