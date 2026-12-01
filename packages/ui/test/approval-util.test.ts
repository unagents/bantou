import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { byAsked, createSnapshotReader, canRevoke, declineReasonText, isAlreadyResolved, isForbidden, isGone, isLedgerMissing, isOthersChange, isUnacked, needsAttention, STATUS_LABEL, targetLines, timeText, upsert } from "../api/approval-util";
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

  const add = (v: string[], e: string) => (v.includes(e) ? v : [...v, e]);

  test("events that arrive during a read are put on its result again: one read, and the old snapshot does not lose them", async () => {
    const g = gate<string[]>();
    let n = 0;
    let state: string[] = [];
    const r = createSnapshotReader<string[], string>(() => (n++, g.promise), (v) => (state = v), add);
    const p = r.load();
    for (const e of ["e1", "e2"]) {
      state = add(state, e);
      r.touched(e);
    }
    g.resolve(["old"]);
    assert.equal(await p, true);
    assert.deepEqual(state, ["old", "e1", "e2"]);
    assert.equal(n, 1, "not read again");
  });

  test("events that keep coming faster than a read do not hold the result back, and no read is repeated", async () => {
    const g = gate<string[]>();
    let n = 0;
    let applied = 0;
    const r = createSnapshotReader<string[], string>(() => (n++, g.promise), () => applied++, add);
    const p = r.load();
    for (let i = 0; i < 50; i++) {
      r.touched(`e${i}`);
      await Promise.resolve();
    }
    g.resolve([]);
    r.touched("late");
    assert.equal(await p, true);
    assert.equal(applied, 1);
    assert.equal(n, 1);
  });

  test("an event from before the read started, or from an earlier read, is not put on a later result", async () => {
    let state: string[] = [];
    const gs = [gate<string[]>(), gate<string[]>()];
    let n = 0;
    const r = createSnapshotReader<string[], string>(() => gs[n++]!.promise, (v) => (state = v), add);
    r.touched("before");
    const first = r.load();
    r.touched("during-1");
    gs[0]!.resolve(["s1"]);
    assert.equal(await first, true);
    assert.deepEqual(state, ["s1", "during-1"]);
    const second = r.load();
    gs[1]!.resolve(["s2"]);
    assert.equal(await second, true);
    assert.deepEqual(state, ["s2"]);
  });

  test("two reads at once: the newer one gets only the events since it started", async () => {
    let state: string[] = [];
    const gs = [gate<string[]>(), gate<string[]>()];
    let n = 0;
    const r = createSnapshotReader<string[], string>(() => gs[n++]!.promise, (v) => (state = v), add);
    const first = r.load();
    r.touched("a");
    const second = r.load();
    r.touched("b");
    gs[0]!.resolve(["old"]);
    assert.equal(await first, false);
    gs[1]!.resolve(["new"]);
    assert.equal(await second, true);
    assert.deepEqual(state, ["new", "b"]);
  });

  test("a read that a newer read overtook and that fails afterwards is dropped: its error does not come out", async () => {
    const g1 = gate<number>();
    let fail!: (e: Error) => void;
    const failing = new Promise<number>((_, rej) => (fail = rej));
    const ps = [failing, g1.promise];
    let n = 0;
    let state = 0;
    const r = createSnapshotReader<number, never>(() => ps[n++]!, (v) => (state = v), (v) => v);
    const first = r.load();
    const second = r.load();
    g1.resolve(2);
    assert.equal(await second, true);
    fail(new Error("old read failed"));
    assert.equal(await first, false);
    assert.equal(state, 2);
  });

  test("the newest read's failure is thrown", async () => {
    const r = createSnapshotReader<number, never>(async () => Promise.reject(new Error("down")), () => {}, (v) => v);
    await assert.rejects(r.load(), /down/);
  });

  test("no event: applied once", async () => {
    let state: number[] = [];
    const r = createSnapshotReader<number[], never>(async () => [1], (v) => (state = v), (v) => v);
    assert.equal(await r.load(), true);
    assert.deepEqual(state, [1]);
  });

  test("a read that a newer read overtook is dropped", async () => {
    const g1 = gate<number>();
    const g2 = gate<number>();
    const gs = [g1, g2];
    let n = 0;
    let state = 0;
    const r = createSnapshotReader<number, never>(() => gs[n++]!.promise, (v) => (state = v), (v) => v);
    const first = r.load();
    const second = r.load();
    g2.resolve(2);
    assert.equal(await second, true);
    g1.resolve(1);
    assert.equal(await first, false);
    assert.equal(state, 2);
  });
});

describe("isOthersChange (the toast for a change by another client)", () => {
  const approved = { id: "a", status: "approved" as const };

  test("before the ledger was read once nothing is announced, whether the list has the entry or not (a rename's event carries the current status)", () => {
    assert.equal(isOthersChange(approved, [], false, false), false);
    assert.equal(isOthersChange(approved, [{ id: "a", status: "asked" }], false, false), false);
  });

  test("after the first read: a resolve of an entry the list does not have, or has in another status, is announced", () => {
    assert.equal(isOthersChange(approved, [], true, false), true);
    assert.equal(isOthersChange(approved, [{ id: "a", status: "asked" }], true, false), true);
  });

  test("a status the list already has (a rename, an ack) and this screen's own press are not announced", () => {
    assert.equal(isOthersChange(approved, [{ id: "a", status: "approved" }], true, false), false);
    assert.equal(isOthersChange(approved, [{ id: "a", status: "asked" }], true, true), false);
  });
});
