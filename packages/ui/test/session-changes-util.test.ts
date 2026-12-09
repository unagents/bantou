import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchSessionChanges } from "../api/session-changes-util";
import { GraphqlError } from "../api/graphql-client";
import { Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES, Q_SESSION_CHANGES_NO_STATUS } from "../api/graphql-docs";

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

test("asks for the status and keeps the known values; a null or unknown status is dropped", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    return { sessionChanges: [
      { name: "a", status: "todo" }, { name: "b", status: "plan" }, { name: "c", status: "doing" }, { name: "d", status: "done" },
      { name: "e", status: null }, { name: "f", status: "blocked" },
    ] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES]);
  assert.ok(/\bstatus\b/.test(Q_SESSION_CHANGES));
  assert.deepEqual(got, [
    { name: "a", status: "todo" }, { name: "b", status: "plan" }, { name: "c", status: "doing" }, { name: "d", status: "done" },
    { name: "e" }, { name: "f" },
  ]);
});

test("falls back to the query without status when the center rejects status (a center older than status)", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    if (/\bstatus\b/.test(q)) throw new GraphqlError('Cannot query field "status" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
    return { sessionChanges: [{ name: "a", title: "T" }, { name: "b" }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES, Q_SESSION_CHANGES_NO_STATUS]);
  assert.ok(!/\bstatus\b/.test(Q_SESSION_CHANGES_NO_STATUS) && /\btitle\b/.test(Q_SESSION_CHANGES_NO_STATUS));
  assert.deepEqual(got, [{ name: "a", title: "T" }, { name: "b" }]);
});

test("a center without status and title ends with the names-only query", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    if (/\bstatus\b/.test(q)) throw new GraphqlError('Cannot query field "status" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
    if (/\btitle\b/.test(q)) throw new GraphqlError('Cannot query field "title" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
    return { sessionChanges: [{ name: "a" }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES, Q_SESSION_CHANGES_NO_STATUS, Q_SESSION_CHANGES_NAMES]);
  assert.deepEqual(got, [{ name: "a" }]);
});
