// Pure helpers of the approval screen (no Tauri / Nuxt import: tested on its own). The question, the options and the target
// are the center's ledger values and are never rewritten here; this file only orders, classifies and words the states.

import type { Approval, ApprovalStatus } from "../types/approval";

/** The text of each status, for the history. `approved` is not worded "承認": the option chosen may be a "do not" one (design 8.3). */
export const STATUS_LABEL: Record<ApprovalStatus, string> = {
  asked: "確定待ち",
  approved: "確定済み",
  rejected: "却下",
  acted: "着手済み",
  declined: "cap が拒んだ",
  withdrawn: "cap が取り下げ",
  revoked: "取り消し済み",
};

/** `declineReason` kinds of `approval_ack` (design 5). Anything else is shown as it is. */
export const DECLINE_REASON_LABEL: Record<string, string> = {
  mismatch: "答えが問いと合わない（mismatch）",
  superseded: "古い問い（superseded）",
  unclear: "どの案か決まらない（unclear）",
  safety: "示していない害が分かった（safety）",
  blocked: "権限・認証・error で実行できない（blocked）",
};

export const declineReasonText = (r: string): string => DECLINE_REASON_LABEL[r] ?? r;

/** Resolved (`approved` / `acted`) and the cap has not answered `approval_ack` yet: shown until it does (design 5). */
export const isUnacked = (a: Approval): boolean => a.status === "approved" && !a.ackedAt;

/** What the screen keeps in view: the cap refused it, or it is approved and no ack came. */
export const needsAttention = (a: Approval): boolean => a.status === "declined" || isUnacked(a);

/** A revoke applies to a resolved entry the cap may still act on or has acted on (the center accepts both, design 8.3). */
export const canRevoke = (a: Approval): boolean => a.status === "approved" || a.status === "acted";

/** The last time anything happened to the entry (ISO strings sort as text; a missing one is ""). */
export function lastAt(a: Approval): string {
  return [a.askedAt, a.resolvedAt, a.ackedAt, a.withdrawnAt, a.revokedAt].reduce<string>((m, t) => (t && t > m ? t : m), "");
}

/** Newest first. */
export const byRecent = (a: Approval, b: Approval): number => (lastAt(a) < lastAt(b) ? 1 : lastAt(a) > lastAt(b) ? -1 : 0);

/** Replace the entry with the same id, or add it. */
export function upsert(list: readonly Approval[], a: Approval): Approval[] {
  return list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a];
}

/** The target as lines `key: value` (the center sends an object of strings); any other shape is shown as JSON. */
export function targetLines(target: unknown): { key: string; value: string }[] {
  if (target && typeof target === "object" && !Array.isArray(target)) {
    return Object.entries(target as Record<string, unknown>).map(([key, v]) => ({ key, value: typeof v === "string" ? v : JSON.stringify(v) }));
  }
  return target === null || target === undefined ? [] : [{ key: "", value: typeof target === "string" ? target : JSON.stringify(target) }];
}

/** `FORBIDDEN` from the center (a key of the `mcp` kind), or a 403 from the web relay (it does not let this mutation through). */
export function isForbidden(e: unknown): boolean {
  const x = e as { code?: string; status?: number } | null;
  return x?.code === "FORBIDDEN" || x?.status === 403;
}

export const isAlreadyResolved = (e: unknown): boolean => (e as { code?: string } | null)?.code === "ALREADY_RESOLVED";

/** `at` (ISO) as the screens write a time: local `YYYY-MM-DD HH:mm`. An unreadable value is shown as it is. */
export function timeText(at: string | null | undefined): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** `kind id` of the client that resolved / revoked. */
export const clientText = (c: { kind: string; id: string } | null | undefined): string => (c ? `${c.kind} ${c.id}` : "");
