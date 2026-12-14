// Deleting a request: the words of the confirmation, the reason of a failure, and the phases of the confirmation dialog
// as pure functions (RequestDeleteDialog.vue only draws them). Moved from binone's client/app/utils/requestDelete.ts
// onto the center's `deleteSessionRequest` (no dependency on it). Pure (no Tauri / Nuxt import), tested on its own.
import { CENTER_DETAIL_UNSUPPORTED } from "./session-changes-util";

/** What the confirmation shows about the request. `lane` is the list status word. */
export interface DeleteTarget {
  id: string;
  title: string;
  change: string | null;
  lane: string;
}

/** The lines of the confirmation: the title, that it cannot be undone, and that the change goes too. */
export function deleteConfirmation(target: DeleteTarget): { title: string; warning: string; changeNote: string | null } {
  const change = target.change?.trim() ? target.change : null;
  // A todo has a change that is made with it; a request with a change always loses it.
  const changeNote = change ? `change『${change}』も一緒に消えます。` : target.lane === "todo" ? "この依頼の change も一緒に消えます。" : null;
  return { title: target.title, warning: "この操作は元に戻せません。", changeNote };
}

/** A failed deletion as the center answered it (`RequestDetailError`): `code` is `extensions.code`, `reason` and `missing` as the center gives them. */
export interface DeleteFailure {
  code: string | null;
  reason?: string;
  missing?: string[];
  /** The center's (or the transport's) own text. */
  detail: string;
  /** The center does not know the operation (an older center). */
  unsupported?: boolean;
}

/** The reason of a failed deletion in Japanese; the center's own text is added separately by the screen. */
export function describeDeleteError(error: DeleteFailure): string {
  if (error.unsupported) return `${CENTER_DETAIL_UNSUPPORTED}（削除はできません）。`;
  switch (error.reason) {
    case "not_deletable":
      return "todo より先に進んでいるため削除できません。";
    case "change_shared":
      return "同じ change に別の依頼が紐づいており、一緒に消えてしまうため削除しませんでした。";
    case "multiple_stores":
      return "複数の store に属しているため削除しませんでした。";
    case "delete_failed":
      return "openspec-mcp が削除に失敗しました。一部だけ消えている場合があります。一覧を読み直して確かめてください。";
    case "outcome_unknown":
      return "消えたか分かりません。自動では送り直しません。一覧を読み直して確かめてください。";
    case "unsupported_by_openspec_mcp": {
      const missing = error.missing ?? [];
      return `openspec-mcp が未対応のため、何も消していません${missing.length ? `（欠けているツール: ${missing.join("、")}）` : ""}。`;
    }
  }
  switch (error.code) {
    case "NOT_FOUND":
      return "既に消えています。一覧を読み直します。";
    case "OUTCOME_UNKNOWN":
      return "消えたか分かりません。自動では送り直しません。一覧を読み直して確かめてください。";
    case "EXTERNAL_UNAVAILABLE":
      return "openspec-mcp に届かないため、何も消していません。";
    case "BAD_USER_INPUT":
      return "削除できませんでした（入力の誤りです）。";
    default:
      // No code: the call went out and no answer came back (the transport cannot tell "never reached" from "reached, no answer").
      // Never claim it was not deleted (binone: gateway.rs send_failure reports "sent, no answer" as an unknown outcome).
      if (isOutcomeUnknown(error)) return "削除が届いたか分かりません。一覧で確かめてください。";
      return "削除できませんでした。";
  }
}

/**
 * The deletion may or may not have happened: the center says so, or the call got no answer at all (a failure without a code that
 * is not the "center does not know it" rejection, which sent nothing). Moved from binone's `outcome_unknown` kind, which its
 * gateway gives to a mutation that was sent without an answer (src-tauri/src/api/gateway.rs `send_failure`, `read_failure`).
 */
export function isOutcomeUnknown(error: Pick<DeleteFailure, "code" | "reason" | "unsupported">): boolean {
  if (error.code === "OUTCOME_UNKNOWN" || error.reason === "outcome_unknown") return true;
  return error.code === null && !error.reason && !error.unsupported;
}

/**
 * After these the detail and the list are read again at once (the request may be gone, or half gone). "Already gone"
 * (NOT_FOUND) is not one: nothing is read until the dialog is closed, which closes the detail and reads the list once.
 */
export function shouldSettle(error: Pick<DeleteFailure, "code" | "reason" | "unsupported">): boolean {
  return isOutcomeUnknown(error) || error.reason === "delete_failed";
}

/** What a screen does with an answer: `leave` (the request is gone: close it), `reload` (it may be gone or half gone: read again), `none`. */
export type AfterDelete = "leave" | "reload" | "none";

/** `NOT_FOUND` means it is already gone (leave); an unknown or partial outcome is read again; other failures change nothing. */
export function afterDelete(result: { type: "succeeded" } | { type: "failed"; error: Pick<DeleteFailure, "code" | "reason" | "unsupported"> }): AfterDelete {
  if (result.type === "succeeded") return "leave";
  const { error } = result;
  if (error.code === "NOT_FOUND" && !error.reason) return "leave";
  return shouldSettle(error) ? "reload" : "none";
}

export type DeletePhase =
  | { phase: "confirm" }
  | { phase: "sending" }
  | { phase: "failed"; message: string; detail: string; settle: boolean; closes: boolean; after: AfterDelete };

export const DELETE_CONFIRM: DeletePhase = { phase: "confirm" };

/**
 * When the dialog is closed after a failure that found the request already gone, or that left its outcome unknown, the detail
 * closes too and the list is read again. A partial deletion (`delete_failed`) keeps the detail (as binone's does): the request
 * is still there, read again.
 */
export function leavesOnClose(state: DeletePhase): boolean {
  return state.phase === "failed" && state.closes;
}

/** The dialog may be closed unless a deletion is on its way. */
export function canCloseDelete(state: DeletePhase): boolean {
  return state.phase !== "sending";
}

/** The delete button works only in the confirm phase. */
export function canSendDelete(state: DeletePhase): boolean {
  return state.phase === "confirm";
}

export type DeleteEvent = { type: "confirm" } | { type: "succeeded" } | { type: "failed"; error: DeleteFailure };

export type DeleteStep = { state: DeletePhase; send: boolean; emit: "deleted" | null };

/** One step of the dialog. `send` is true exactly when the deletion is to be sent (once). */
export function stepDelete(state: DeletePhase, event: DeleteEvent): DeleteStep {
  if (event.type === "confirm") {
    return state.phase === "confirm" ? { state: { phase: "sending" }, send: true, emit: null } : { state, send: false, emit: null };
  }
  if (state.phase !== "sending") return { state, send: false, emit: null };
  if (event.type === "succeeded") return { state: DELETE_CONFIRM, send: false, emit: "deleted" };
  const { error } = event;
  return {
    state: { phase: "failed", message: describeDeleteError(error), detail: error.detail, settle: shouldSettle(error), closes: closesDetail(error), after: afterDelete(event) },
    send: false,
    emit: null,
  };
}

/** The detail closes with the dialog after: already gone, or an unknown outcome (with success, these are the only three). */
export function closesDetail(error: Pick<DeleteFailure, "code" | "reason" | "unsupported">): boolean {
  return (error.code === "NOT_FOUND" && !error.reason) || isOutcomeUnknown(error);
}
