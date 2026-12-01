import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { byRecent, canRevoke, declineReasonText, isAlreadyResolved, isForbidden, isUnacked, needsAttention, STATUS_LABEL, targetLines, timeText, upsert } from "../api/approval-util";
import { Q_APPROVALS, S_APPROVALS_CHANGED } from "../api/approval-docs";
import type { Approval } from "../types/approval";

const base: Approval = {
  id: "a",
  session: "master-cap",
  question: "q",
  options: ["する", "しない"],
  operation: "merge",
  target: { repo: "r" },
  digest: "d",
  status: "asked",
  askedAt: "2026-12-01T10:00:00.000Z",
  option: null,
  resolvedBy: null,
  resolvedAt: null,
  revokedBy: null,
  revokedAt: null,
  withdrawnAt: null,
  ackedAt: null,
  declineReason: null,
};

describe("what stays in view", () => {
  test("a refused entry and an approved one without an ack are kept in view; an acted / waiting / rejected one is not", () => {
    assert.equal(needsAttention({ ...base, status: "declined", declineReason: "mismatch" }), true);
    assert.equal(needsAttention({ ...base, status: "approved", option: "する" }), true);
    assert.equal(needsAttention({ ...base, status: "approved", option: "する", ackedAt: "2026-12-01T11:00:00.000Z" }), false);
    for (const status of ["asked", "rejected", "acted", "withdrawn", "revoked"] as const) assert.equal(needsAttention({ ...base, status }), false, status);
    assert.equal(isUnacked({ ...base, status: "acted" }), false);
  });

  test("a revoke is offered for approved and acted entries only", () => {
    const can = (["asked", "approved", "rejected", "acted", "declined", "withdrawn", "revoked"] as const).filter((status) => canRevoke({ ...base, status }));
    assert.deepEqual(can, ["approved", "acted"]);
  });

  test("approved is never worded as an approval (the option chosen may be a 'do not')", () => {
    assert.ok(!STATUS_LABEL.approved.includes("承認"));
  });
});

describe("list helpers", () => {
  test("upsert replaces by id and appends a new one", () => {
    const l = upsert([base], { ...base, status: "rejected" });
    assert.equal(l.length, 1);
    assert.equal(l[0]?.status, "rejected");
    assert.equal(upsert(l, { ...base, id: "b" }).length, 2);
  });

  test("byRecent puts the latest event first (an ack counts)", () => {
    const old = { ...base, id: "old", askedAt: "2026-12-01T09:00:00.000Z" };
    const acked = { ...base, id: "acked", askedAt: "2026-12-01T08:00:00.000Z", ackedAt: "2026-12-01T12:00:00.000Z" };
    assert.deepEqual([old, acked].sort(byRecent).map((a) => a.id), ["acked", "old"]);
  });

  test("target lines: an object of strings as it is, another shape as JSON, nothing as nothing", () => {
    assert.deepEqual(targetLines({ repo: "r", n: 3 }), [{ key: "repo", value: "r" }, { key: "n", value: "3" }]);
    assert.deepEqual(targetLines("x"), [{ key: "", value: "x" }]);
    assert.deepEqual(targetLines(null), []);
  });

  test("decline reasons are worded; an unknown one is shown as it is; an unreadable time is shown as it is", () => {
    assert.ok(declineReasonText("blocked").includes("blocked"));
    assert.equal(declineReasonText("new-kind"), "new-kind");
    assert.equal(timeText("not a time"), "not a time");
    assert.equal(timeText(null), "");
  });
});

describe("errors", () => {
  test("FORBIDDEN (center) and a 403 (the web relay) make the screen read-only; ALREADY_RESOLVED is told apart", () => {
    assert.equal(isForbidden({ code: "FORBIDDEN" }), true);
    assert.equal(isForbidden({ status: 403 }), true);
    assert.equal(isForbidden({ code: "NOT_FOUND", status: 200 }), false);
    assert.equal(isForbidden(new Error("x")), false);
    assert.equal(isAlreadyResolved({ code: "ALREADY_RESOLVED" }), true);
    assert.equal(isAlreadyResolved({ code: "FORBIDDEN" }), false);
  });
});

describe("documents", () => {
  test("the read asks for the waiting questions and the history; the stream asks for every field the screen shows", () => {
    assert.ok(Q_APPROVALS.includes("pendingApprovals") && Q_APPROVALS.includes("approvals {"));
    for (const f of ["question", "options", "operation", "target", "resolvedBy", "ackedAt", "declineReason", "revokedBy"]) assert.ok(S_APPROVALS_CHANGED.includes(f), f);
  });
});
