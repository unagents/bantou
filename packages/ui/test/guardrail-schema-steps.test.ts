import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { parseDocument } from "yaml";
import { addStep, moveStep, readSchemaSteps, removeStep, requiresOf, schemaNameError, stepProblems, updateApply, updateStep } from "../composables/guardrailSchemaSteps";

const specDriven = readFileSync(new URL("./fixtures/openspec-spec-driven/schema.yaml", import.meta.url), "utf8");

const SRC = `# top comment
name: mine # inline
version: 1
description: d
artifacts:
  # first
  - id: a
    generates: a.md
    custom: keep
    requires: []
  - id: b
    generates: b.md
    requires:
      - a
apply:
  requires: [b]
  tracks: b.md
  instruction: go
extra: tail # end
`;

const steps = (t: string) => {
  const r = readSchemaSteps(t);
  assert.ok(r.ok);
  return r;
};
/** Everything but artifacts / apply, as JSON, plus the comment lines outside artifacts. */
const rest = (t: string) => {
  const o = parseDocument(t).toJSON() as Record<string, unknown>;
  delete o.artifacts;
  delete o.apply;
  return o;
};

describe("readSchemaSteps", () => {
  test("artifacts as steps, apply", () => {
    const r = steps(SRC);
    assert.deepEqual(r.steps.map((s) => [s.id, s.generates, s.requires]), [["a", "a.md", []], ["b", "b.md", ["a"]]]);
    assert.deepEqual(r.apply, { requires: ["b"], tracks: "b.md", instruction: "go" });
  });
  test("openspec spec-driven: 4 steps and apply", () => {
    const r = steps(specDriven);
    assert.deepEqual(r.steps.map((s) => s.id), ["proposal", "specs", "design", "tasks"]);
    assert.deepEqual(r.steps[3]!.requires, ["specs", "design"]);
    assert.equal(r.steps[1]!.generates, "specs/**/*.md");
    assert.ok(r.steps[0]!.instruction.startsWith("Create the proposal document"));
    assert.deepEqual(r.apply?.requires, ["tasks"]);
    assert.equal(r.apply?.tracks, "tasks.md");
    assert.deepEqual(stepProblems(r.steps, r.apply), []);
  });
  test("unreadable YAML / wrong shapes give a reason", () => {
    for (const t of ["a: [\n", "- 1\n", "artifacts: 3\n", "artifacts:\n  - x\n", "apply: [1]\n"]) {
      const r = readSchemaSteps(t);
      assert.equal(r.ok, false, t);
      if (!r.ok) assert.ok(r.error.length > 0);
    }
    assert.throws(() => addStep("a: [\n"));
  });
  test("empty text: no steps", () => {
    assert.deepEqual(readSchemaSteps(""), { ok: true, steps: [], apply: null });
  });
});

describe("write back", () => {
  test("openspec spec-driven reads and writes back the same", () => {
    assert.equal(parseDocument(specDriven).toString({ flowCollectionPadding: false }), specDriven);
    // a no-op edit leaves the text as it is
    assert.equal(updateStep(specDriven, 0, { id: "proposal" }), specDriven);
    assert.equal(updateApply(specDriven, { tracks: "tasks.md", requires: ["tasks"] }), specDriven);
  });
  test("add: at the end of artifacts, apply and the rest kept", () => {
    const t = addStep(SRC, { id: "c", generates: "c.md", requires: ["b"] });
    const r = steps(t);
    assert.deepEqual(r.steps.map((s) => s.id), ["a", "b", "c"]);
    assert.deepEqual(r.steps[2]!.requires, ["b"]);
    assert.deepEqual(rest(t), rest(SRC));
    for (const c of ["# top comment", "# inline", "# first", "# end", "custom: keep"]) assert.ok(t.includes(c), c);
  });
  test("remove", () => {
    const t = removeStep(SRC, 0);
    assert.deepEqual(steps(t).steps.map((s) => s.id), ["b"]);
    assert.deepEqual(rest(t), rest(SRC));
    assert.ok(t.startsWith("# top comment\nname: mine # inline\n"));
    assert.throws(() => removeStep(SRC, 5));
  });
  test("edit: keys set, empty optional key removed, unknown keys kept", () => {
    let t = updateStep(SRC, 0, { description: "first doc", instruction: "line1\nline2\n", template: "a.md" });
    let s = steps(t).steps[0]!;
    assert.equal(s.description, "first doc");
    assert.equal(s.instruction, "line1\nline2\n");
    assert.ok(t.includes("custom: keep"));
    t = updateStep(t, 0, { template: "" });
    assert.ok(!/template:/.test(t));
    t = updateStep(t, 1, { requires: [] });
    assert.deepEqual(steps(t).steps[1]!.requires, []);
    assert.deepEqual(rest(t), rest(SRC));
    assert.ok(t.includes("# top comment") && t.includes("# end"));
  });
  test("move up / down, out of range unchanged", () => {
    const t = moveStep(SRC, 1, -1);
    assert.deepEqual(steps(t).steps.map((s) => s.id), ["b", "a"]);
    assert.deepEqual(steps(moveStep(t, 0, 1)).steps.map((s) => s.id), ["a", "b"]);
    assert.equal(moveStep(SRC, 0, -1), SRC);
    assert.equal(moveStep(SRC, 1, 1), SRC);
    assert.deepEqual(rest(t), rest(SRC));
  });
  test("apply: edited, made when missing, never removed", () => {
    let t = updateApply(SRC, { instruction: "" , tracks: "x.md" });
    const r = steps(t);
    assert.ok(r.apply);
    assert.equal(r.apply.tracks, "x.md");
    t = updateApply("name: n\n", { requires: ["a"] });
    assert.deepEqual(steps(t).apply?.requires, ["a"]);
    // removing every step leaves apply
    t = removeStep(removeStep(SRC, 0), 0);
    assert.deepEqual(steps(t).steps, []);
    assert.ok(steps(t).apply);
  });
  test("add to a schema with no artifacts", () => {
    const t = addStep("name: n # c\n", { id: "x", generates: "x.md" });
    assert.ok(t.startsWith("name: n # c\n"));
    assert.deepEqual(steps(t).steps.map((s) => s.id), ["x"]);
  });
});

describe("stepProblems", () => {
  test("requires naming a missing id, empty and repeated ids", () => {
    const r = steps(SRC);
    assert.deepEqual(stepProblems(r.steps, r.apply), []);
    const p = stepProblems(steps(removeStep(SRC, 0)).steps, r.apply);
    assert.deepEqual(p, ["step b の requires の a は steps に無い"]);
    const q = stepProblems(steps(removeStep(SRC, 1)).steps, r.apply);
    assert.deepEqual(q, ["apply の requires の b は steps に無い"]);
    const e = steps(addStep(addStep(SRC, { id: "a", generates: "z" }), {})).steps;
    assert.deepEqual(stepProblems(e, null), ["step の id が重なっている: a", "4 番目の step に id が無い"]);
  });
});

describe("schemaNameError / requiresOf", () => {
  test("names", () => {
    assert.equal(schemaNameError("spec-driven", []), null);
    assert.equal(schemaNameError("a.b_c-1", ["x"]), null);
    assert.ok(schemaNameError("", []));
    assert.ok(schemaNameError("-a", []));
    assert.ok(schemaNameError("a/b", []));
    assert.ok(schemaNameError("x", ["x"]));
  });
  test("requires text", () => {
    assert.deepEqual(requiresOf(" a, b  c,,"), ["a", "b", "c"]);
  });
});
