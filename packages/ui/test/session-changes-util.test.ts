import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchSessionChanges } from "../api/session-changes-util";
import { GraphqlError } from "../api/graphql-client";
import { Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES } from "../api/graphql-docs";

test("falls back to the names-only query when the center rejects title (old schema)", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    if (q === Q_SESSION_CHANGES) throw new GraphqlError('Cannot query field "title" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
    return { sessionChanges: [{ name: "a" }, { name: "b" }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES]);
  assert.deepEqual(got, [{ name: "a" }, { name: "b" }]);
});

test("a null or missing title still lists the change", async () => {
  const got = await fetchSessionChanges(async () => ({ sessionChanges: [{ name: "a", title: null }, { name: "b", title: "T" }] }));
  assert.deepEqual(got, [{ name: "a" }, { name: "b", title: "T" }]);
});

test("other errors are not retried", async () => {
  let n = 0;
  await assert.rejects(fetchSessionChanges(async () => { n++; throw new GraphqlError("down", "OPERATION_FAILED"); }));
  assert.equal(n, 1);
});
