// Can the session list be trusted to be whole, and what to say when it cannot. One place: the screens, the drafts and the selection
// ask the same question before they take "not on the list" for "gone".
import type { SessionList } from "../types";

type ListState = Pick<SessionList, "reachable" | "reason">;

/**
 * The list has every session. false: the center could not be asked (`reachable` false), or it answered with a `reason`: it could not
 * read some of its records, so a session may only be missing from the list. Nothing of a session is thrown away then.
 */
export const listIsWhole = (l: ListState): boolean => l.reachable && !l.reason;

/** How the center's reason starts when it could not read its session records (packages/center/src/sessions.ts, `recordsProblem`). */
const RECORDS = /^session の記録を読めていない/;

/** The line under the header: what happened and what to do. `detail` = the center's own sentence (which file, why), shown when opened. null: nothing to say here. */
export function listNotice(l: ListState): { text: string; detail: string } | null {
  if (!l.reason) return null;
  const records = RECORDS.test(l.reason);
  // the center cannot be asked: the screens say 「つながらない」 as before
  if (!l.reachable && !records) return null;
  const fix = "center のある機械で記録を直して、center を起動し直してください";
  if (!l.reachable) return { text: `セッションの記録を読めないので、一覧が欠けているかもしれません。${fix}`, detail: l.reason };
  if (records) return { text: `Codex など、Claude 以外のセッションの記録を読めません。${fix}`, detail: l.reason };
  return { text: "一覧に出ていないセッションが在るかもしれません。理由は「詳しく」で見られます", detail: l.reason };
}

/** The mark on a session whose center is not trusted now: not "cannot connect" when the center did answer. */
export const unreachableLabel = (reason: string | null | undefined): string => (reason && RECORDS.test(reason) ? "記録を読めない" : "つながらない");
