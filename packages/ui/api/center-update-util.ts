import { isSchemaRejection } from "./session-changes-util";
import type { CenterUpdate, CenterUpdateWorkingState } from "../types";

/** A center without the update feature: its schema rejects the document (validation error). Anything else is a real failure. */
export const isCenterUpdateUnsupported = isSchemaRejection;

/** The wait for the center to come back after which the screen also points to the center's host (it keeps waiting). */
export const RESTART_GIVE_UP_MS = 3 * 60 * 1000;

export const STEP_LABELS: Record<string, string> = {
  downloading: "取得中",
  checking: "検査中",
  staging: "準備中",
  stopping: "center を停止中",
  replacing: "入れ替え中",
  starting: "起動中",
  verifying: "確認中",
  rolling_back: "前の版に戻しています",
};

export const stepLabel = (step: string | null): string => (step ? STEP_LABELS[step] ?? step : "更新中");

export const WORKING_LABELS: Record<CenterUpdateWorkingState, string> = {
  working: "作業中",
  needs_input: "入力待ち",
  unknown: "状態不明",
  remote: "remote の指示が未完了",
};

/** The center is mid-replacement (a `state: updating`, or a step that is still moving). */
export const isUpdating = (u: CenterUpdate | null): boolean => !!u && u.state === "updating";

export type UpdateOutcome = { kind: "succeeded"; text: string; note?: string } | { kind: "failed" | "rolled_back" | "rollback_failed"; text: string; reason: string | null };

/** "12/8 3:10" (no year, 24-hour, local time); the raw text when it is not a date, null when there is none. */
export function shortTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The result to show once the update ended (`succeeded` / `failed`), or null while it has not. */
export function outcomeOf(u: CenterUpdate | null): UpdateOutcome | null {
  if (!u) return null;
  const at = shortTime(u.resultAt);
  const when = at ? `${at} に` : "";
  if (u.state === "succeeded") {
    // The updater can add a note to a success (e.g. a hint when the messenger does not connect): still a success.
    return { kind: "succeeded", text: `${when}${u.currentVersion} に更新しました`, ...(u.message ? { note: u.message } : {}) };
  }
  if (u.state !== "failed") return null;
  const reason = u.message;
  if (u.step === "rolled_back") return { kind: "rolled_back", text: `${when}更新に失敗し、前の版に戻りました`, reason };
  if (u.step === "rollback_failed") return { kind: "rollback_failed", text: `${when}更新に失敗し、前の版に戻せませんでした`, reason };
  return { kind: "failed", text: `${when}更新に失敗しました（center は動いたままです）`, reason };
}

/** The label of the "check" button and whether each button can be pressed. */
export function controlsOf(u: CenterUpdate | null, busy: boolean) {
  const free = !!u && u.canUpdate && !busy && u.state !== "updating" && u.state !== "checking";
  return {
    canCheck: free,
    canUpdate: free && u.available && !!u.latestVersion,
    /** The update button is shown whenever a newer version is known, also beside a failure result. */
    showUpdate: !!u && u.available && !!u.latestVersion && u.state !== "updating",
    updateLabel: u?.latestVersion ? `${u.latestVersion} に更新` : "更新",
  };
}

/** "確認した時刻" text; before any check it is 未確認. */
export function checkedText(u: CenterUpdate): string {
  if (!u.checkedAt) return "未確認";
  const d = new Date(u.checkedAt);
  return Number.isNaN(d.getTime()) ? u.checkedAt : d.toLocaleString("ja-JP");
}

/**
 * The confirm dialog's "更新する" can be pressed: the list was read again since it opened (`fresh`), no working session or the
 * user ticked the box.
 */
export const canConfirm = (working: number, ticked: boolean, busy: boolean, fresh = true): boolean => fresh && !busy && (working === 0 || ticked);

/** What the confirm was shown for. When it changes under the open confirm, the tick is no longer about this. */
export const confirmKey = (u: CenterUpdate | null): string => (u ? JSON.stringify([u.host, u.latestVersion, u.workingSessions]) : "");

/** Names in `current` that the user did not see in `acknowledged`. */
export const newlyWorking = (current: { name: string }[], acknowledged: string[]): string[] => current.map((w) => w.name).filter((n) => !acknowledged.includes(n));
