import assert from "node:assert/strict";
import { test } from "node:test";
import { checkExchange } from "../../e2e/schema-check";

// The e2e fake center is checked against the real center schema; make sure the check itself notices drift.

test("an answer matching the schema passes", () => {
  assert.deepEqual(checkExchange("query { remotes { remote_id } }", { remotes: [{ remote_id: "x" }] }), []);
});

test("a renamed field in the answer is reported", () => {
  const p = checkExchange("query { remotes { remote_id } }", { remotes: [{ remote_idd: "x" }] });
  assert.ok(p.some((m) => m.includes("remote_idd")), p.join("\n"));
});

test("a field of a document missing from the schema is reported", () => {
  assert.ok(checkExchange("query { remotes { nope } }", { remotes: [] }).length > 0);
});
