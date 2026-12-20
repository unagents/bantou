import assert from "node:assert/strict";
import { test } from "node:test";
import { parse, validate } from "graphql";
import * as approvalDocs from "../../ui/api/approval-docs.ts";
import * as docs from "../../ui/api/graphql-docs.ts";
import * as remoteAgentDocs from "../../center-client/src/remote-agents.ts";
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

// The shared documents of the remote agents (packages/center-client/src/remote-agents.ts), same check.
test("every GraphQL document of the remote agents is valid against the schema", () => {
  const schema = buildSchema();
  const all = Object.entries(remoteAgentDocs).filter(([k, v]) => /_(QUERY|MUTATION)$/.test(k) && typeof v === "string") as [string, string][];
  assert.equal(all.length, 4);
  for (const [name, source] of all) assert.deepEqual(validate(schema, parse(source)).map((e) => e.message), [], name);
});

// The change row carries the request (requirement) id; the screens' documents that ask for it must be valid against the schema.
test("SessionChange has requirementId (the documents the screens send for the list ask for it)", () => {
  const schema = buildSchema();
  const source = "query SessionChanges($session: String!) { sessionChanges(session: $session) { requirementId name title status } }";
  assert.deepEqual(validate(schema, parse(source)).map((e) => e.message), []);
});

// The documents for the request detail, the artifact and the delete (the screens' own copies are checked by the loop above once they exist).
test("the request detail, artifact and delete documents are valid against the schema", () => {
  const schema = buildSchema();
  const sources: Record<string, string> = {
    detail: `query D($session: String!, $id: String!) { sessionRequest(session: $session, id: $id) {
      id title lane project kind protocol tags change updatedAt body steps { id label status } history { source at summary }
      artifacts { name capability status present approval { approved approvedAt } }
      missingSources { item artifact service kind reason detail } deletable } }`,
    artifact: "query A($session: String!, $id: String!, $name: String!, $capability: String) { sessionRequestArtifact(session: $session, id: $id, name: $name, capability: $capability) { name capability content } }",
    delete: "mutation X($session: String!, $id: String!) { deleteSessionRequest(session: $session, id: $id) { id title change } }",
  };
  for (const [name, source] of Object.entries(sources)) {
    assert.deepEqual(validate(schema, parse(source)).map((e) => e.message), [], name);
  }
});
