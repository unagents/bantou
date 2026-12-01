import { approvalsCanResolve, listApprovals, onApprovalsChanged, rejectApproval, resolveApproval, revokeApproval } from "../api/approvals";
import { byRecent, isAlreadyResolved, isForbidden, needsAttention, upsert } from "../api/approval-util";
import type { Approval, ApprovalChange } from "../types/approval";

// The approval ledger as the screens see it. One state for the whole app (the header's count and the dialog read the same
// list): the subscription `approvalsChanged` keeps it current, and every (re)open of the stream reads the ledger again (nothing is
// replayed). No polling.
const approvals = ref<Approval[]>([]);
const loadError = ref<string | null>(null);
/** Why this client cannot resolve (shown instead of the buttons); null: it can. */
const readOnlyReason = ref<string | null>(null);
/** Ids this screen pressed itself: their change is not announced as "someone else resolved". */
const own = new Set<string>();
const WEB_READ_ONLY = "この画面からは確定できない（desktop の承認の画面で押す）";
const KEY_READ_ONLY = "この接続の鍵は確定できない種類（MCP 用）。desktop 用の接続設定で繋ぎ直す";

let users = 0;
let stop: (() => void) | undefined;

async function reload() {
  try {
    approvals.value = await listApprovals();
    loadError.value = null;
  } catch (e) {
    loadError.value = String(e);
  }
}

export function useApprovals() {
  const toast = useToast();

  function announce(c: ApprovalChange) {
    const a = c.approval;
    if (!a || own.has(a.id)) return;
    if (c.reason === "approved" || c.reason === "rejected" || c.reason === "revoked") {
      const what = c.reason === "rejected" ? "却下された" : c.reason === "revoked" ? "取り消された" : "確定された";
      toast.add({ title: `承認の依頼が${what}（${a.session}）`, description: a.option ?? a.question, color: "info" });
    }
  }

  function onChange(c: ApprovalChange) {
    if (!c.approval) {
      // the stream (re)opened: a change in between has no event. A new connection may carry another kind of key.
      if (approvalsCanResolve()) readOnlyReason.value = null;
      void reload();
      return;
    }
    approvals.value = upsert(approvals.value, c.approval);
    announce(c);
  }

  /** Start listening (the app's page, once). Returns the function that stops it. */
  function start(): () => void {
    users++;
    if (users === 1) {
      if (!approvalsCanResolve()) readOnlyReason.value = WEB_READ_ONLY;
      stop = onApprovalsChanged(onChange);
    }
    return () => {
      if (--users === 0) {
        stop?.();
        stop = undefined;
      }
    };
  }

  /** Waiting questions, oldest first (the one asked first is answered first). */
  const pending = computed(() => approvals.value.filter((a) => a.status === "asked").sort((a, b) => (a.askedAt < b.askedAt ? -1 : 1)));
  const history = computed(() => approvals.value.filter((a) => a.status !== "asked").sort(byRecent));
  const attentionCount = computed(() => approvals.value.filter(needsAttention).length);

  /** Run a press. FORBIDDEN → read-only from now on; ALREADY_RESOLVED → read the ledger again and show the result (not an error). Returns an error text, or null. */
  async function press(a: Approval, call: () => Promise<Approval>): Promise<string | null> {
    own.add(a.id);
    try {
      approvals.value = upsert(approvals.value, await call());
      return null;
    } catch (e) {
      if (isAlreadyResolved(e)) {
        await reload();
        return null;
      }
      own.delete(a.id);
      if (isForbidden(e)) {
        readOnlyReason.value = approvalsCanResolve() ? KEY_READ_ONLY : WEB_READ_ONLY;
        return null;
      }
      return String(e);
    }
  }

  return {
    approvals,
    pending,
    history,
    attentionCount,
    loadError,
    readOnlyReason,
    start,
    reload,
    /** One press: choose `option`. */
    choose: (a: Approval, option: string) => press(a, () => resolveApproval(a.id, option)),
    reject: (a: Approval) => press(a, () => rejectApproval(a.id)),
    revoke: (a: Approval) => press(a, () => revokeApproval(a.id)),
  };
}
