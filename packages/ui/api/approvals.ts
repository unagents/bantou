import { getTransport } from "~/tauri";
import type { Approval, ApprovalChange } from "../types/approval";
import { M_REJECT_APPROVAL, M_RESOLVE_APPROVAL, M_REVOKE_APPROVAL, Q_APPROVALS, Q_CLIENT_KIND, S_APPROVALS_CHANGED } from "./approval-docs";
import { graphql } from "./graphql";

// The approval ledger of the center (docs/design/approval-via-center.md), through the same GraphQL client as the other screens
// (desktop: the host app makes the request; never the webview's own fetch). Documents follow `packages/center/src/graphql/schema-*.ts`.

/** Every entry of the ledger: the history and the waiting questions (`pendingApprovals` wins when both name an id). */
export async function listApprovals(): Promise<Approval[]> {
  const r = await graphql.request<{ pendingApprovals: Approval[]; approvals: Approval[] }>(Q_APPROVALS);
  const pending = new Set(r.pendingApprovals.map((a) => a.id));
  return [...r.pendingApprovals, ...r.approvals.filter((a) => !pending.has(a.id))];
}

/** Choose one option of a waiting question (`resolveApproval`): one call, no confirmation. A refusal comes back as an error. */
export const resolveApproval = async (id: string, option: string): Promise<Approval> =>
  (await graphql.request<{ resolveApproval: Approval }>(M_RESOLVE_APPROVAL, { id, option })).resolveApproval;

/** Reject a waiting question (`rejectApproval`). */
export const rejectApproval = async (id: string): Promise<Approval> =>
  (await graphql.request<{ rejectApproval: Approval }>(M_REJECT_APPROVAL, { id })).rejectApproval;

/** Revoke an approved entry (`revokeApproval`). Before the cap acts it stops; after, the cap is told and asks again. */
export const revokeApproval = async (id: string): Promise<Approval> =>
  (await graphql.request<{ revokeApproval: Approval }>(M_REVOKE_APPROVAL, { id })).revokeApproval;

/**
 * Whether this client can ever resolve: the desktop (the host app calls the center with its own key) and the web, whose backend
 * lets the approval mutations through (`WEB_ALLOWED_MUTATIONS`; its transport says so with `resolvesApprovals`). Whether the key is of the `mcp` kind the center says
 * (`centerInfo.clientKind`, `clientKind()` below); an older center that does not say it is found out from `FORBIDDEN` on a press.
 */
export const approvalsCanResolve = (): boolean => {
  const t = getTransport() as { graphqlHost?: unknown; resolvesApprovals?: boolean };
  return !!t.graphqlHost || t.resolvesApprovals === true;
};

/** The kind of the key this client calls the center with (`centerInfo.clientKind`: desktop / mcp). null: the center does not say (an older one, or no identity). */
export async function clientKind(): Promise<"desktop" | "mcp" | null> {
  const k = (await graphql.request<{ centerInfo: { clientKind?: string | null } }>(Q_CLIENT_KIND)).centerInfo.clientKind;
  return k === "desktop" || k === "mcp" ? k : null;
}

/** One stream shared by every listener (as in `sessions.ts`); the stream (re)opening is reported as `{ reason: "changed", approval: null }`: read again, nothing is replayed. */
type Listener = (c: ApprovalChange) => void;
/** The stream broke and is retried (`retrying`), or was refused and is given up (`rejected`: 401 / 403, a login page, a document the center does not know). `open`: it is (re)opened. */
export type StreamState = { state: "open" } | { state: "retrying" | "rejected"; message: string | null };
type StateListener = (s: StreamState) => void;
const listeners = new Set<Listener>();
const stateListeners = new Set<StateListener>();
let close: (() => void) | undefined;

function openStream(): () => void {
  const tell = (s: StreamState) => [...stateListeners].forEach((l) => l(s));
  return graphql.subscribe<{ approvalsChanged: ApprovalChange }>(S_APPROVALS_CHANGED, () => ({}), {
    onNext: (d) => [...listeners].forEach((l) => l(d.approvalsChanged)),
    onOpen: () => {
      tell({ state: "open" });
      [...listeners].forEach((l) => l({ reason: "changed", approval: null }));
    },
    onStatus: (state, message) => tell({ state, message }),
  });
}

export function onApprovalsChanged(handler: Listener, onState?: StateListener): () => void {
  listeners.add(handler);
  if (onState) stateListeners.add(onState);
  close ??= openStream();
  return () => {
    listeners.delete(handler);
    if (onState) stateListeners.delete(onState);
    if (listeners.size === 0) {
      close?.();
      close = undefined;
    }
  };
}

/** Open the stream again (the connection settings were saved: it may point at another center now, and a stream given up with 401 / 403 is tried afresh). */
export function restartApprovalsStream(): void {
  if (!close) return;
  close();
  close = openStream();
}
