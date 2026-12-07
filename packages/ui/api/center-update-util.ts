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

export type UpdateOutcome = { kind: "succeeded"; text: string } | { kind: "failed" | "rolled_back" | "rollback_failed"; text: string; reason: string | null };

/** The result to show once the update ended (`succeeded` / `failed`), or null while it has not. */
export function outcomeOf(u: CenterUpdate | null): UpdateOutcome | null {
  if (!u) return null;
  if (u.state === "succeeded") return { kind: "succeeded", text: `${u.currentVersion} に更新しました` };
  if (u.state !== "failed") return null;
  const reason = u.message;
  if (u.step === "rolled_back") return { kind: "rolled_back", text: "更新に失敗し、前の版に戻りました", reason };
  if (u.step === "rollback_failed") return { kind: "rollback_failed", text: "更新に失敗し、前の版に戻せませんでした", reason };
  return { kind: "failed", text: "更新に失敗しました（center は動いたままです）", reason };
}

/** The label of the "check" button and whether each button can be pressed. */
export function controlsOf(u: CenterUpdate | null, busy: boolean) {
  const free = !!u && u.canUpdate && !busy && u.state !== "updating" && u.state !== "checking";
  return {
    canCheck: free,
    canUpdate: free && u.state === "available" && !!u.latestVersion,
    updateLabel: u?.latestVersion ? `${u.latestVersion} に更新` : "更新",
  };
}

/** "確認した時刻" text; before any check it is 未確認. */
export function checkedText(u: CenterUpdate): string {
  if (!u.checkedAt) return "未確認";
  const d = new Date(u.checkedAt);
  return Number.isNaN(d.getTime()) ? u.checkedAt : d.toLocaleString("ja-JP");
}

/** The confirm dialog's "更新する" can be pressed: no working session, or the user ticked the box. */
export const canConfirm = (working: number, ticked: boolean, busy: boolean): boolean => !busy && (working === 0 || ticked);
