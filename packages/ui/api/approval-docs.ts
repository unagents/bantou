// The GraphQL documents of the approval screen (no Tauri / Nuxt import, so they are tested on their own). Fields follow
// `packages/center/src/graphql/schema-*.ts`.

export const APPROVAL_FIELDS = `id session question options operation target digest status askedAt option
  resolvedBy { kind id } resolvedAt revokedBy { kind id } revokedAt withdrawnAt ackedAt declineReason sessionGoneAt`;

// One read: the waiting questions (`pendingApprovals`) and the whole ledger (`approvals`, the history).
export const Q_APPROVALS = `query Approvals { pendingApprovals { ${APPROVAL_FIELDS} } approvals { ${APPROVAL_FIELDS} } }`;
// The kind of the caller's own key (`centerInfo.clientKind`); a center older than this field answers a validation error.
export const Q_CLIENT_KIND = `query ApprovalClientKind { centerInfo { clientKind } }`;
export const M_RESOLVE_APPROVAL = `mutation ResolveApproval($id: String!, $option: String!) { resolveApproval(id: $id, option: $option) { ${APPROVAL_FIELDS} } }`;
export const M_REJECT_APPROVAL = `mutation RejectApproval($id: String!) { rejectApproval(id: $id) { ${APPROVAL_FIELDS} } }`;
export const M_REVOKE_APPROVAL = `mutation RevokeApproval($id: String!) { revokeApproval(id: $id) { ${APPROVAL_FIELDS} } }`;
export const S_APPROVALS_CHANGED = `subscription ApprovalsChanged { approvalsChanged { reason approval { ${APPROVAL_FIELDS} } } }`;

