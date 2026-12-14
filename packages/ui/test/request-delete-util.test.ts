// The cases of binone's tests/requestDelete.test.ts, written against the center's failure (code / reason / missing).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  afterDelete,
  canCloseDelete,
  canSendDelete,
  deleteConfirmation,
  DELETE_CONFIRM,
  describeDeleteError,
  leavesOnClose,
  shouldSettle,
  stepDelete,
  type DeleteFailure,
} from "../api/request-delete-util";

const err = (code: string | null, reason?: string, more: Partial<DeleteFailure> = {}): DeleteFailure => ({ code, detail: "center text", ...(reason ? { reason } : {}), ...more });

describe("the confirmation", () => {
  test("shows the title and that it cannot be undone", () => {
    const c = deleteConfirmation({ id: "r1", title: "ログイン画面", change: null, lane: "draft" });
    assert.equal(c.title, "ログイン画面");
    assert.ok(c.warning.includes("元に戻せません"));
    assert.equal(c.changeNote, null);
  });
  test("names the change that goes with it", () => {
    assert.ok(deleteConfirmation({ id: "r1", title: "t", change: "add-login", lane: "todo" }).changeNote!.includes("change『add-login』も一緒に消えます"));
  });
  test("says the change goes for a todo even when its name is not known", () => {
    assert.ok(deleteConfirmation({ id: "r1", title: "t", change: null, lane: "todo" }).changeNote!.includes("change"));
  });
  test("keeps an empty title as it is (the dialog words the fallback)", () => {
    assert.equal(deleteConfirmation({ id: "r1", title: "", change: null, lane: "draft" }).title, "");
  });
});

describe("the reason of a failure", () => {
  test("is the Japanese text of the spec for each reason", () => {
    assert.equal(describeDeleteError(err("BAD_USER_INPUT", "not_deletable")), "todo より先に進んでいるため削除できません。");
    assert.ok(describeDeleteError(err("BAD_USER_INPUT", "change_shared")).includes("同じ change に別の依頼が紐づいており、一緒に消えてしまうため削除しませんでした"));
    assert.ok(describeDeleteError(err("BAD_USER_INPUT", "multiple_stores")).includes("複数の store に属しているため削除しませんでした"));
    assert.ok(describeDeleteError(err("EXTERNAL_UNAVAILABLE", "delete_failed")).includes("一部だけ消えている場合があります"));
    assert.equal(describeDeleteError(err("NOT_FOUND")), "既に消えています。一覧を読み直します。");
    assert.ok(describeDeleteError(err("OUTCOME_UNKNOWN", "outcome_unknown")).includes("消えたか分かりません。自動では送り直しません"));
    assert.ok(describeDeleteError(err("OUTCOME_UNKNOWN")).includes("自動では送り直しません"));
    assert.equal(describeDeleteError(err("EXTERNAL_UNAVAILABLE")), "openspec-mcp に届かないため、何も消していません。");
  });
  test("names the tools openspec-mcp lacks, and nothing when none is named", () => {
    const text = describeDeleteError(err("EXTERNAL_UNAVAILABLE", "unsupported_by_openspec_mcp", { missing: ["delete", "change"] }));
    assert.ok(text.includes("未対応") && text.includes("欠けているツール: delete、change") && text.includes("何も消していません"));
    assert.ok(!describeDeleteError(err("EXTERNAL_UNAVAILABLE", "unsupported_by_openspec_mcp")).includes("欠けているツール"));
  });
  test("an older center is said not to support it (the same sentence as the detail)", () => {
    const text = describeDeleteError(err(null, undefined, { unsupported: true }));
    assert.ok(text.startsWith("この center は詳細に未対応です"));
  });
  test("a failure with no code (the call went out, no answer came back) is told as unknown, never as 'not deleted'", () => {
    assert.equal(describeDeleteError(err(null)), "削除が届いたか分かりません。一覧で確かめてください。");
    assert.ok(!describeDeleteError(err(null)).includes("削除できませんでした"));
  });
  test("has a text for every code, a transport failure included", () => {
    for (const code of [null, "NOT_FOUND", "BAD_USER_INPUT", "EXTERNAL_UNAVAILABLE", "OUTCOME_UNKNOWN", "SOMETHING_NEW"]) assert.ok(describeDeleteError(err(code)).length > 0, String(code));
  });
  test("asks for the detail and the list to be read again at once only when the request may be gone or half gone (not for 'already gone')", () => {
    assert.equal(shouldSettle(err("NOT_FOUND")), false);
    assert.equal(shouldSettle(err(null)), true);
    assert.equal(shouldSettle(err(null, undefined, { unsupported: true })), false);
    assert.equal(shouldSettle(err("OUTCOME_UNKNOWN", "outcome_unknown")), true);
    assert.equal(shouldSettle(err("EXTERNAL_UNAVAILABLE", "delete_failed")), true);
    assert.equal(shouldSettle(err("BAD_USER_INPUT", "not_deletable")), false);
    assert.equal(shouldSettle(err("EXTERNAL_UNAVAILABLE")), false);
  });
});

describe("the dialog's phases", () => {
  test("sends nothing until the user confirms, and then exactly once", () => {
    assert.equal(canSendDelete(DELETE_CONFIRM), true);
    const sent = stepDelete(DELETE_CONFIRM, { type: "confirm" });
    assert.deepEqual(sent, { state: { phase: "sending" }, send: true, emit: null });
    // pressing again while it is on its way sends nothing
    const again = stepDelete(sent.state, { type: "confirm" });
    assert.equal(again.send, false);
    assert.equal(again.state.phase, "sending");
  });
  test("cannot be closed or pressed again while sending", () => {
    assert.equal(canCloseDelete({ phase: "sending" }), false);
    assert.equal(canSendDelete({ phase: "sending" }), false);
    assert.equal(canCloseDelete(DELETE_CONFIRM), true);
  });
  test("emits deleted on success", () => {
    assert.equal(stepDelete({ phase: "sending" }, { type: "succeeded" }).emit, "deleted");
  });
  test("shows the reason and the center's text on failure, stays open, and does not resend", () => {
    const step = stepDelete({ phase: "sending" }, { type: "failed", error: err("BAD_USER_INPUT", "not_deletable") });
    assert.equal(step.send, false);
    assert.equal(step.emit, null);
    assert.deepEqual(step.state, { phase: "failed", message: "todo より先に進んでいるため削除できません。", detail: "center text", settle: false, closes: false, after: "none" });
    assert.equal(canCloseDelete(step.state), true);
    // a failed dialog does not send again by itself, nor by a stray confirm
    assert.equal(stepDelete(step.state, { type: "confirm" }).send, false);
    assert.equal(canSendDelete(step.state), false);
  });
  test("ignores an answer that arrives when nothing is being sent", () => {
    assert.deepEqual(stepDelete(DELETE_CONFIRM, { type: "succeeded" }), { state: DELETE_CONFIRM, send: false, emit: null });
  });
});

describe("what a screen does after each answer", () => {
  test("leaves on success and on 'already gone', reads again when the outcome is unknown or partial, and does nothing otherwise", () => {
    assert.equal(afterDelete({ type: "succeeded" }), "leave");
    assert.equal(afterDelete({ type: "failed", error: err("NOT_FOUND") }), "leave");
    assert.equal(afterDelete({ type: "failed", error: err("OUTCOME_UNKNOWN") }), "reload");
    assert.equal(afterDelete({ type: "failed", error: err("BAD_USER_INPUT", "outcome_unknown") }), "reload");
    assert.equal(afterDelete({ type: "failed", error: err("EXTERNAL_UNAVAILABLE", "delete_failed") }), "reload");
    assert.equal(afterDelete({ type: "failed", error: err(null) }), "reload");
    assert.equal(afterDelete({ type: "failed", error: err("BAD_USER_INPUT", "not_deletable") }), "none");
    assert.equal(afterDelete({ type: "failed", error: err("EXTERNAL_UNAVAILABLE") }), "none");
  });
  test("closing the dialog closes the detail only after 'already gone' and after an unknown outcome (a partial deletion keeps it); not after a refusal", () => {
    const sending = stepDelete(DELETE_CONFIRM, { type: "confirm" }).state;
    const gone = stepDelete(sending, { type: "failed", error: err("NOT_FOUND") });
    assert.deepEqual(gone.state, { phase: "failed", message: "既に消えています。一覧を読み直します。", detail: "center text", settle: false, closes: true, after: "leave" });
    assert.equal(leavesOnClose(gone.state), true);
    assert.equal(leavesOnClose(stepDelete(sending, { type: "failed", error: err("OUTCOME_UNKNOWN") }).state), true);
    assert.equal(leavesOnClose(stepDelete(sending, { type: "failed", error: err(null) }).state), true);
    assert.equal(leavesOnClose(stepDelete(sending, { type: "failed", error: err("EXTERNAL_UNAVAILABLE", "delete_failed") }).state), false);
    assert.equal(stepDelete(sending, { type: "failed", error: err("EXTERNAL_UNAVAILABLE", "delete_failed") }).state.phase === "failed" && (stepDelete(sending, { type: "failed", error: err("EXTERNAL_UNAVAILABLE", "delete_failed") }).state as { settle: boolean }).settle, true);
    assert.equal(leavesOnClose(stepDelete(sending, { type: "failed", error: err("BAD_USER_INPUT", "not_deletable") }).state), false);
    assert.equal(leavesOnClose(stepDelete(sending, { type: "failed", error: err("EXTERNAL_UNAVAILABLE") }).state), false);
    assert.equal(leavesOnClose(DELETE_CONFIRM), false);
  });
});
