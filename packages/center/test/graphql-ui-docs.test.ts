import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, validate } from "graphql";
import * as approvalDocs from "../../ui/api/approval-docs.ts";
import * as docs from "../../ui/api/graphql-docs.ts";
import { buildSchema } from "../src/graphql/schema.js";

// The documents the screens send (packages/ui/api/graphql-docs.ts) must be valid against this center's schema:
// a field renamed or dropped here would otherwise only show on a screen.
test("every GraphQL document of the screens is valid against the schema", () => {
  const schema = buildSchema();
  const all = Object.entries(docs).filter(([k, v]) => /^[QMS]_/.test(k) && typeof v === "string") as [string, string][];
  assert.ok(all.length >= 19, `documents found: ${all.length}`);
  assert.ok(all.some(([name]) => name === "Q_SESSION_CHANGES"));
  for (const [name, source] of all) {
    const errors = validate(schema, parse(source));
    assert.deepEqual(
      errors.map((e) => e.message),
      [],
      `${name}`,
    );
  }
});

// The approval screen's documents (packages/ui/api/approval-docs.ts), same check.
test("every GraphQL document of the approval screen is valid against the schema", () => {
  const schema = buildSchema();
  const all = Object.entries(approvalDocs).filter(([k, v]) => /^[QMS]_/.test(k) && typeof v === "string") as [string, string][];
  assert.ok(all.length >= 5, `documents found: ${all.length}`);
  for (const [name, source] of all) {
    assert.deepEqual(
      validate(schema, parse(source)).map((e) => e.message),
      [],
      `${name}`,
    );
  }
});
