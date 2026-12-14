import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CENTER_DETAIL_UNSUPPORTED,
  deleteSessionRequest,
  fetchSessionChanges,
  fetchSessionRequest,
  fetchSessionRequestArtifact,
  RequestDetailError,
  toRequestDetailError,
} from "../api/session-changes-util";
import { GraphqlError } from "../api/graphql-client";
import { Q_SESSION_CHANGES, Q_SESSION_CHANGES_NAMES, Q_SESSION_CHANGES_NO_STATUS, Q_SESSION_CHANGES_WITH_ID } from "../api/graphql-docs";

test("falls back to the names-only query when the center rejects title (old schema)", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    if (q !== Q_SESSION_CHANGES_NAMES) throw new GraphqlError('Cannot query field "title" on type "SessionChange".', "GRAPHQL_VALIDATION_FAILED");
    return { sessionChanges: [{ name: "a" }, { name: "b" }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID, Q_SESSION_CHANGES_NAMES]);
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
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID]);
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
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID, Q_SESSION_CHANGES_NO_STATUS]);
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
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID, Q_SESSION_CHANGES_NO_STATUS, Q_SESSION_CHANGES_NAMES]);
  assert.deepEqual(got, [{ name: "a" }]);
});

const rejects = (field: string) => new GraphqlError(`Cannot query field "${field}" on type "SessionChange".`, "GRAPHQL_VALIDATION_FAILED");

test("asks for the request id first and keeps it on the rows; a missing or empty id is dropped", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    return { sessionChanges: [{ name: "a", title: "T", status: "doing", requirementId: "r1" }, { name: "a", requirementId: "" }, { name: "b", requirementId: null }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID]);
  assert.ok(/\brequirementId\b/.test(Q_SESSION_CHANGES_WITH_ID));
  assert.deepEqual(got, [{ name: "a", title: "T", status: "doing", requirementId: "r1" }, { name: "a" }, { name: "b" }]);
});

test("a center that rejects requirementId lists the changes as before (the rows cannot be opened)", async () => {
  const asked: string[] = [];
  const got = await fetchSessionChanges(async (q) => {
    asked.push(q);
    if (q === Q_SESSION_CHANGES_WITH_ID) throw rejects("requirementId");
    return { sessionChanges: [{ name: "a", title: "T", status: "todo" }] };
  });
  assert.deepEqual(asked, [Q_SESSION_CHANGES_WITH_ID, Q_SESSION_CHANGES]);
  assert.deepEqual(got, [{ name: "a", title: "T", status: "todo" }]);
  assert.equal("requirementId" in got[0]!, false);
});

test("a center that knows status but not requirementId, then rejects status in the next step, still ends on a document it knows", async () => {
  const got = await fetchSessionChanges(async (q) => {
    if (q === Q_SESSION_CHANGES_WITH_ID) throw rejects("requirementId");
    if (q === Q_SESSION_CHANGES) throw rejects("status");
    return { sessionChanges: [{ name: "a", title: "T" }] };
  });
  assert.deepEqual(got, [{ name: "a", title: "T" }]);
});

test("another failure while asking for the id is not asked again", async () => {
  let n = 0;
  await assert.rejects(fetchSessionChanges(async () => { n++; throw new GraphqlError("down", "OPERATION_FAILED"); }));
  assert.equal(n, 1);
});

// -- request detail ------------------------------------------------------------------------------------------------

const detail = { id: "r1", title: "T", lane: "todo", project: "", kind: "", protocol: "", tags: [], change: null, updatedAt: 1, body: "b", artifacts: [], missingSources: [], deletable: true };

test("the detail is asked with the session and the id, and steps and history come back empty", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const got = await fetchSessionRequest(async (q, v) => { calls.push([q, v]); return { sessionRequest: detail }; }, "s", "r1");
  assert.deepEqual(calls[0]![1], { session: "s", id: "r1" });
  assert.match(calls[0]![0], /sessionRequest\(session: \$session, id: \$id\)/);
  assert.deepEqual(got, { ...detail, steps: [], history: [] });
});

test("a center that rejects the detail query says it does not support the detail (never an empty detail)", async () => {
  const send = async () => { throw new GraphqlError('Cannot query field "sessionRequest" on type "Query".', "GRAPHQL_VALIDATION_FAILED"); };
  const e = await fetchSessionRequest(send, "s", "r1").then(() => null, (x: unknown) => x);
  assert.ok(e instanceof RequestDetailError);
  assert.equal(e.unsupported, true);
  assert.equal(e.message, CENTER_DETAIL_UNSUPPORTED);
  assert.match(e.detail, /center が詳細に未対応/);
  assert.match(e.detail, /sessionRequest/);
});

test("the artifact query and the delete mutation are also read as unsupported when the center rejects them", async () => {
  const send = async () => { throw new GraphqlError('Cannot query field "x" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED"); };
  for (const run of [() => fetchSessionRequestArtifact(send, "s", "r1", "specs", "cap"), () => deleteSessionRequest(send, "s", "r1")]) {
    const e = await run().then(() => null, (x: unknown) => x);
    assert.ok(e instanceof RequestDetailError && e.unsupported && e.message === CENTER_DETAIL_UNSUPPORTED);
  }
});

test("the artifact query sends the capability or null; the delete mutation is sent once and its failure keeps code, reason and missing", async () => {
  const sent: Record<string, unknown>[] = [];
  const got = await fetchSessionRequestArtifact(async (_q, v) => { sent.push(v); return { sessionRequestArtifact: { name: "design", content: "c" } }; }, "s", "r1", "design");
  assert.deepEqual(sent, [{ session: "s", id: "r1", name: "design", capability: null }]);
  assert.equal(got.content, "c");

  let n = 0;
  const error = new GraphqlError("削除できない", "BAD_USER_INPUT", 200, { reason: "unsupported_by_openspec_mcp", missing: ["delete"] });
  const e = await deleteSessionRequest(async () => { n++; throw error; }, "s", "r1").then(() => null, (x: unknown) => x);
  assert.equal(n, 1);
  assert.ok(e instanceof RequestDetailError);
  assert.deepEqual([e.code, e.reason, e.missing, e.unsupported, e.message], ["BAD_USER_INPUT", "unsupported_by_openspec_mcp", ["delete"], false, "削除できない"]);
});

test("a transport failure keeps its text and has no code; a RequestDetailError is passed on as it is", () => {
  const e = toRequestDetailError(new GraphqlError("つながらない: x"));
  assert.deepEqual([e.code, e.unsupported, e.detail], [null, false, "つながらない: x"]);
  assert.equal(toRequestDetailError(e), e);
});
