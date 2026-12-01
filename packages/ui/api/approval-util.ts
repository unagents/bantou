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

/** The session that asked was deleted (the center marks the entry; nothing will answer it or be told of it). */
export const isGone = (a: Approval): boolean => !!a.sessionGoneAt;

/** Approved and the cap has not answered `approval_ack` yet: shown until it does (design 5). A deleted session never will: not counted. */
export const isUnacked = (a: Approval): boolean => a.status === "approved" && !a.ackedAt && !isGone(a);

/**
 * What the screen keeps in view: the cap refused it (until the same session puts its next question, or the session is deleted: design 5, 8.1),
 * or it is approved and no ack came. `all` is the ledger, to find the next question of the same session.
 */
export function needsAttention(a: Approval, all: readonly Approval[] = []): boolean {
  if (isGone(a)) return false;
  if (a.status === "declined") return !all.some((x) => x.id !== a.id && x.session === a.session && x.askedAt > a.askedAt);
  return isUnacked(a);
}

/** A revoke applies to a resolved entry the cap may still act on or has acted on (the center accepts both, design 8.3). A deleted session's entry is not offered: nothing is left to stop. */
export const canRevoke = (a: Approval): boolean => (a.status === "approved" || a.status === "acted") && !isGone(a);

/** Newest asked first. `askedAt` never changes, so a row keeps its place when an ack or a revoke arrives (the revoke button stays under the pointer). */
export const byAsked = (a: Approval, b: Approval): number => (a.askedAt < b.askedAt ? 1 : a.askedAt > b.askedAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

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

/** The center has no approval ledger (a version before it): GraphQL's validation error names a field of it. Retrying will not help. */
export function isLedgerMissing(e: unknown): boolean {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === "GRAPHQL_VALIDATION_FAILED" || /Cannot query field "(pendingApprovals|approvals|approvalsChanged)"/.test(x?.message ?? String(e));
}

/**
 * Reads a whole snapshot without letting it overwrite a newer change. `touched(e)` is called by each event that changes the list by itself:
 * the events that arrived during a read are put on its result again (`replay`, in the order they came) before it is applied, so the read
 * is not repeated however often events come. A read that a newer read overtook is dropped, its failure too.
 */
export function createSnapshotReader<T, E>(read: () => Promise<T>, apply: (v: T) => void, replay: (v: T, e: E) => T): { load: () => Promise<boolean>; touched: (e: E) => void } {
  let readSeq = 0;
  /** Reads on their way, and the events that came since the oldest of them started. */
  let reading = 0;
  let during: E[] = [];
  return {
    touched: (e) => {
      if (reading > 0) during.push(e);
    },
    /** true: applied; false: dropped (a newer read took over). Throws what `read` throws, unless it was overtaken. */
    async load() {
      const mine = ++readSeq;
      const from = during.length;
      reading++;
      try {
        const v = await read();
        if (mine !== readSeq) return false;
        apply(during.slice(from).reduce(replay, v));
        return true;
      } catch (e) {
        if (mine !== readSeq) return false;
        throw e;
      } finally {
        if (--reading === 0) during = [];
      }
    },
  };
}

/**
 * Whether a change is announced as "someone else resolved it" (the toast). Not before the ledger was read once (`loaded`): until then
 * the list cannot tell a change from a state it would have had (the center also sends a session's rename as an event carrying the
 * entry's current status). Not for this screen's own press (`own`), and not for a status the list already has.
 * After the first read, a resolve of an entry the list does not have is announced.
 */
export function isOthersChange(a: Pick<Approval, "id" | "status">, list: readonly Pick<Approval, "id" | "status">[], loaded: boolean, own: boolean): boolean {
  return loaded && !own && list.find((x) => x.id === a.id)?.status !== a.status;
}
