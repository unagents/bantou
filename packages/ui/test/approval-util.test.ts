import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { byAsked, createSnapshotReader, canRevoke, declineReasonText, isAlreadyResolved, isForbidden, isGone, isLedgerMissing, isUnacked, needsAttention, STATUS_LABEL, targetLines, timeText, upsert } from "../api/approval-util";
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

  test("a refused entry stops being counted when the same session asks its next question, or when the session is deleted (it stays in the history)", () => {
    const declined: Approval = { ...base, id: "d1", status: "declined", declineReason: "mismatch" };
    const next = { ...base, id: "d2", askedAt: "2026-12-01T10:30:00.000Z" };
    const other = { ...base, id: "d3", session: "careery", askedAt: "2026-12-01T10:30:00.000Z" };
    const older = { ...base, id: "d0", askedAt: "2026-12-01T09:00:00.000Z" };
    assert.equal(needsAttention(declined, [declined, other, older]), true, "another session's question / an older one does not end it");
    assert.equal(needsAttention(declined, [declined, next]), false);
    assert.equal(needsAttention({ ...declined, sessionGoneAt: "2026-12-01T11:00:00.000Z" }, [declined]), false);
  });

  test("an entry of a deleted session is not counted, not unacked and cannot be revoked", () => {
    const gone = { ...base, status: "approved" as const, option: "する", sessionGoneAt: "2026-12-01T11:00:00.000Z" };
    assert.equal(isGone(gone), true);
    assert.equal(isUnacked(gone), false);
    assert.equal(needsAttention(gone, [gone]), false);
    assert.equal(canRevoke(gone), false);
    assert.equal(isGone({ ...gone, sessionGoneAt: null }), false);
    assert.equal(canRevoke({ ...gone, sessionGoneAt: null }), true);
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

  test("byAsked: newest asked first, and an ack / revoke arriving later does not move a row", () => {
    const old = { ...base, id: "old", askedAt: "2026-12-01T09:00:00.000Z" };
    const newer = { ...base, id: "newer", askedAt: "2026-12-01T08:00:00.000Z" };
    assert.deepEqual([newer, old].sort(byAsked).map((a) => a.id), ["old", "newer"]);
    const acked = { ...newer, status: "acted" as const, ackedAt: "2026-12-01T12:00:00.000Z" };
    assert.deepEqual([acked, old].sort(byAsked).map((a) => a.id), ["old", "newer"]);
    assert.deepEqual([{ ...base, id: "b" }, { ...base, id: "a" }].sort(byAsked).map((a) => a.id), ["a", "b"], "same time: by id");
  });

  test("a center without the ledger is told by the validation error", () => {
    assert.equal(isLedgerMissing({ code: "GRAPHQL_VALIDATION_FAILED", message: "x" }), true);
    assert.equal(isLedgerMissing(new Error('Cannot query field "pendingApprovals" on type "Query".')), true);
    assert.equal(isLedgerMissing(new Error("つながらない: x")), false);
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
    for (const f of ["question", "options", "operation", "target", "resolvedBy", "ackedAt", "declineReason", "revokedBy", "sessionGoneAt"]) assert.ok(S_APPROVALS_CHANGED.includes(f), f);
  });
});

describe("createSnapshotReader", () => {
  const gate = <T>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };

  test("an event that arrives during a read: the read is done again, so the old snapshot does not overwrite the event", async () => {
    const reads = [gate<string[]>(), gate<string[]>()];
    let n = 0;
    let state: string[] = [];
    const r = createSnapshotReader(() => reads[n++]!.promise, (v) => (state = v));
    const p = r.load();
    state = ["event"];
    r.touched();
    reads[0]!.resolve(["old"]);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(state, ["event"], "the stale snapshot was not applied");
    reads[1]!.resolve(["event", "fresh"]);
    assert.equal(await p, true);
    assert.deepEqual(state, ["event", "fresh"]);
    assert.equal(n, 2);
  });

  test("no event: applied once", async () => {
    let state: number[] = [];
    const r = createSnapshotReader(async () => [1], (v) => (state = v));
    assert.equal(await r.load(), true);
    assert.deepEqual(state, [1]);
  });

  test("a read that a newer read overtook is dropped", async () => {
    const g1 = gate<number>();
    const g2 = gate<number>();
    const gs = [g1, g2];
    let n = 0;
    let state = 0;
    const r = createSnapshotReader(() => gs[n++]!.promise, (v) => (state = v));
    const first = r.load();
    const second = r.load();
    g2.resolve(2);
    assert.equal(await second, true);
    g1.resolve(1);
    assert.equal(await first, false);
    assert.equal(state, 2);
  });
});
