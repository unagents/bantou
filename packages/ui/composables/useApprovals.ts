import { getTransport } from "~/tauri";
import { approvalsCanResolve, clientKind, listApprovals, onApprovalsChanged, rejectApproval, resolveApproval, restartApprovalsStream, revokeApproval, type StreamState } from "../api/approvals";
import { byAsked, createSnapshotReader, isAlreadyResolved, isForbidden, isGone, isLedgerMissing, isOthersChange, needsAttention, upsert } from "../api/approval-util";
import { CENTER_RUNNING_EVENT, OS_WAKE_EVENT } from "../api/sessions";
import type { Approval, ApprovalChange } from "../types/approval";

// The approval ledger as the screens see it. One state for the whole app (the header's count and the dialog read the same
// list): the subscription `approvalsChanged` keeps it current, and every (re)open of the stream reads the ledger again (nothing is
// replayed). No polling; the other times it is read again are the ones the session list uses (the center started, the OS woke).
const approvals = ref<Approval[]>([]);
const loadError = ref<string | null>(null);
/** The stream was given up (401 / 403, a login page, …): the list is no longer kept current until it is opened again. */
const streamError = ref<string | null>(null);
/** The center has no approval ledger (a version before it): shown once, not retried until the connection is renewed. */
const ledgerMissing = ref(false);
/** Why this client cannot resolve (shown instead of the buttons); null: it can. */
const readOnlyReason = ref<string | null>(null);
/** Ids this screen pressed itself and has no answer for yet: their change is not announced as "someone else resolved". */
const own = new Set<string>();
const WEB_READ_ONLY = "この画面からは確定できない（desktop の承認の画面で押す）";
const KEY_READ_ONLY = "この接続の鍵は確定できない種類（MCP 用）。desktop 用の接続設定で繋ぎ直す";
const LEDGER_MISSING = "この center は承認の台帳を持たない版（center を新しい版にする）。承認の画面は使えない";

let users = 0;
let stop: (() => void) | undefined;

/** The ledger was read at least once: before that no change is announced (see `isOthersChange`). */
let loaded = false;

const snapshot = createSnapshotReader<Approval[], Approval>(
  listApprovals,
  (list) => {
    approvals.value = list;
    loaded = true;
  },
  upsert,
);

async function reload(force = false) {
  if (ledgerMissing.value && !force) return;
  try {
    if (!(await snapshot.load())) return;
    loadError.value = null;
    ledgerMissing.value = false;
  } catch (e) {
    if (isLedgerMissing(e)) {
      ledgerMissing.value = true;
      loadError.value = LEDGER_MISSING;
    } else loadError.value = String(e);
  }
}

/** What kind the key of this connection is (`centerInfo.clientKind`). A center that does not say leaves it to `FORBIDDEN` on a press. */
async function checkKind() {
  if (!approvalsCanResolve()) return;
  let kind: Awaited<ReturnType<typeof clientKind>> = null;
  try {
    kind = await clientKind();
  } catch {
    // an older center has no such field
  }
  readOnlyReason.value = kind === "mcp" ? KEY_READ_ONLY : null;
}

function onState(s: StreamState) {
  if (s.state === "open") streamError.value = null;
  else if (s.state === "rejected") {
    streamError.value = isLedgerMissing(s.message) ? LEDGER_MISSING : `承認の更新が止まった（${s.message ?? "拒否された"}）。設定の接続先を確かめて保存すると繋ぎ直す`;
    if (isLedgerMissing(s.message)) ledgerMissing.value = true;
  }
}

/** The connection may have changed (settings saved, the center started, the OS woke): a stream that was given up is opened again and the ledger is read again. */
function renew() {
  ledgerMissing.value = false;
  if (users > 0) restartApprovalsStream();
  else void reload(true);
}

export function useApprovals() {
  const toast = useToast();

  /** A change by someone else: toast. Not for this screen's own press (the answer is the result), not for a state this list already has, and not before the first read. */
  function announce(c: ApprovalChange) {
    const a = c.approval;
    if (!a || !isOthersChange(a, approvals.value, loaded, own.has(a.id))) return;
    if (c.reason === "approved" || c.reason === "rejected" || c.reason === "revoked") {
      const what = c.reason === "rejected" ? "却下された" : c.reason === "revoked" ? "取り消された" : "確定された";
      toast.add({ title: `承認の依頼が${what}（${a.session}）`, description: a.option ?? a.question, color: "info" });
    }
  }

  function onChange(c: ApprovalChange) {
    if (!c.approval) {
      // the stream (re)opened: a change in between has no event. A new connection may carry another kind of key.
      void checkKind();
      void reload(true);
      return;
    }
    announce(c);
    snapshot.touched(c.approval);
    approvals.value = upsert(approvals.value, c.approval);
  }

  /** Start listening (the app's page, once). Returns the function that stops it. */
  function start(): () => void {
    users++;
    if (users === 1) {
      if (!approvalsCanResolve()) readOnlyReason.value = WEB_READ_ONLY;
      stop = onApprovalsChanged(onChange, onState);
      let live = true;
      const unlisten: (() => void)[] = [];
      for (const ev of [OS_WAKE_EVENT, CENTER_RUNNING_EVENT]) {
        void getTransport()
          .listen(ev, renew)
          .then((u) => (live ? unlisten.push(u) : u()));
      }
      const off = stop;
      stop = () => {
        live = false;
        unlisten.forEach((u) => u());
        off();
      };
    }
    return () => {
      if (--users === 0) {
        stop?.();
        stop = undefined;
      }
    };
  }

  /** Waiting questions of a session that still exists, oldest first (the one asked first is answered first). */
  const pending = computed(() => approvals.value.filter((a) => a.status === "asked" && !isGone(a)).sort((a, b) => (a.askedAt < b.askedAt ? -1 : 1)));
  const history = computed(() => approvals.value.filter((a) => a.status !== "asked").sort(byAsked));
  const attentionIds = computed(() => new Set(approvals.value.filter((a) => needsAttention(a, approvals.value)).map((a) => a.id)));
  const attentionCount = computed(() => attentionIds.value.size);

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
      if (isForbidden(e)) {
        readOnlyReason.value = approvalsCanResolve() ? KEY_READ_ONLY : WEB_READ_ONLY;
        return null;
      }
      return String(e);
    } finally {
      // the answer is in: a later change by another client (a revoke, say) is announced
      own.delete(a.id);
    }
  }

  return {
    approvals,
    pending,
    history,
    attentionIds,
    attentionCount,
    loadError,
    streamError,
    readOnlyReason,
    start,
    reload,
    /** The connection settings were saved: open the stream again and read the ledger again. */
    renew,
    /** One press: choose `option`. */
    choose: (a: Approval, option: string) => press(a, () => resolveApproval(a.id, option)),
    reject: (a: Approval) => press(a, () => rejectApproval(a.id)),
    revoke: (a: Approval) => press(a, () => revokeApproval(a.id)),
  };
}
