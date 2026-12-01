import { getTransport } from "~/tauri";
import type { Approval, ApprovalChange } from "../types/approval";
import { M_REJECT_APPROVAL, M_RESOLVE_APPROVAL, M_REVOKE_APPROVAL, Q_APPROVALS, S_APPROVALS_CHANGED } from "./approval-docs";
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
 * Whether this client can ever resolve: only the desktop (the host app calls the center with its own key). The web relay does not
 * let the mutations through, so the web screen is read-only. A desktop whose key is of the `mcp` kind finds it out only from
 * `FORBIDDEN` (the center has no query for the kind of the caller's own key).
 */
export const approvalsCanResolve = (): boolean => !!(getTransport() as { graphqlHost?: unknown }).graphqlHost;

/** One stream shared by every listener (as in `sessions.ts`); the stream (re)opening is reported as `{ reason: "changed", approval: null }`: read again, nothing is replayed. */
type Listener = (c: ApprovalChange) => void;
const listeners = new Set<Listener>();
let close: (() => void) | undefined;

export function onApprovalsChanged(handler: Listener): () => void {
  listeners.add(handler);
  close ??= graphql.subscribe<{ approvalsChanged: ApprovalChange }>(S_APPROVALS_CHANGED, () => ({}), {
    onNext: (d) => [...listeners].forEach((l) => l(d.approvalsChanged)),
    onOpen: () => [...listeners].forEach((l) => l({ reason: "changed", approval: null })),
  });
  return () => {
    listeners.delete(handler);
    if (listeners.size === 0) {
      close?.();
      close = undefined;
    }
  };
}
