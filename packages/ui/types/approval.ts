// Mirror of the center's approval ledger as GraphQL answers it (`packages/center/src/graphql/schema-types.ts`: `Approval`,
// `ApprovalChange`). Kept in its own file. docs/design/approval-via-center.md 3.1 / 8.3.

export type ApprovalStatus = "asked" | "approved" | "rejected" | "acted" | "declined" | "withdrawn" | "revoked";

/** The client that resolved / revoked: `kind` is the kind of its key (desktop / mcp), `id` identifies the key (not the key). */
export interface ApprovalClient {
  kind: string;
  id: string;
}

/** One entry of the ledger. `question` / `options` / `operation` / `target` are the center's own text: the screen shows them as they are. */
export interface Approval {
  id: string;
  session: string;
  question: string;
  options: string[];
  operation: string;
  target: unknown;
  digest: string;
  status: ApprovalStatus;
  askedAt: string;
  option: string | null;
  resolvedBy: ApprovalClient | null;
  resolvedAt: string | null;
  revokedBy: ApprovalClient | null;
  revokedAt: string | null;
  withdrawnAt: string | null;
  ackedAt: string | null;
  declineReason: string | null;
  /** When the session that asked was deleted (the cap cannot answer any more). null: it exists (or the center does not say). */
  sessionGoneAt?: string | null;
}

/** `approvalsChanged`: `reason` is `asked` for a new question, otherwise the status the entry changed to. `null` approval = read again (the stream (re)opened). */
export interface ApprovalChange {
  reason: ApprovalStatus | "changed";
  approval: Approval | null;
}
