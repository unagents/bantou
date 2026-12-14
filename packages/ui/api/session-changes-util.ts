import {
  M_DELETE_SESSION_REQUEST,
  Q_SESSION_CHANGES,
  Q_SESSION_CHANGES_NAMES,
  Q_SESSION_CHANGES_NO_STATUS,
  Q_SESSION_CHANGES_WITH_ID,
  Q_SESSION_REQUEST,
  Q_SESSION_REQUEST_ARTIFACT,
} from "./graphql-docs";
import type { DeletedSessionRequest, SessionRequestArtifact, SessionRequestDetail } from "../types";

/** The change statuses the tiles show (the values OpenSpec derives per requirement, combined by the center). */
export const CHANGE_STATUSES = ["todo", "plan", "doing", "done"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export const isChangeStatus = (value: unknown): value is ChangeStatus => (CHANGE_STATUSES as readonly unknown[]).includes(value);

interface Change { name: string; title?: string | null; status?: string | null; requirementId?: string | null }

/** A rejected query because the center's schema lacks a requested field (an older center without `SessionChange.title`). */
export const isSchemaRejection = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  const message = e instanceof Error ? e.message : String(e);
  return code === "GRAPHQL_VALIDATION_FAILED" || /Cannot query field/i.test(message);
};

const mentionsField = (e: unknown, field: string): boolean =>
  new RegExp(`"${field}"`).test(e instanceof Error ? e.message : String(e));

/**
 * Ask with `requirementId`, `title` and `status`; when an older center rejects a field, ask again without it so the changes still list:
 * a center without `requirementId` is asked the document before it (`name title status`), a center without `status` for `name title`,
 * a center without `title` (it has no `status` either) for the names alone.
 * A null title is dropped; a null or unknown status is dropped (the tile shows no badge); a row without a `requirementId` cannot be opened.
 */
export async function fetchSessionChanges<T extends Change>(request: (query: string) => Promise<{ sessionChanges: T[] }>): Promise<T[]> {
  let result: { sessionChanges: T[] };
  try {
    result = await request(Q_SESSION_CHANGES_WITH_ID);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    result = await fetchWithoutId(request, e);
  }
  return result.sessionChanges.map((c) => {
    const { title, status, requirementId, ...rest } = c;
    return {
      ...rest,
      ...(title ? { title } : {}),
      ...(isChangeStatus(status) ? { status } : {}),
      ...(typeof requirementId === "string" && requirementId !== "" ? { requirementId } : {}),
    } as T;
  });
}

/** The documents without `requirementId` (`rejected`: the schema rejection of the one that asked for it). */
async function fetchWithoutId<T extends Change>(request: (query: string) => Promise<{ sessionChanges: T[] }>, rejected: unknown): Promise<{ sessionChanges: T[] }> {
  if (mentionsField(rejected, "title")) return request(Q_SESSION_CHANGES_NAMES);
  if (mentionsField(rejected, "status")) return withoutStatus(request);
  // `requirementId` is the field the center does not know: the document from before it
  try {
    return await request(Q_SESSION_CHANGES);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    return mentionsField(e, "title") ? request(Q_SESSION_CHANGES_NAMES) : withoutStatus(request);
  }
}

async function withoutStatus<T extends Change>(request: (query: string) => Promise<{ sessionChanges: T[] }>): Promise<{ sessionChanges: T[] }> {
  try {
    return await request(Q_SESSION_CHANGES_NO_STATUS);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    return request(Q_SESSION_CHANGES_NAMES);
  }
}

// -- request detail: the center's `sessionRequest` / `sessionRequestArtifact` / `deleteSessionRequest` ----------------------

/** Said when a row has no request id, or the center does not know the request-detail operations (an older center). */
export const CENTER_DETAIL_UNSUPPORTED = "この center は詳細に未対応です";

/**
 * A failed request-detail call, as the screens read it: the center's `extensions.code` (NOT_FOUND / BAD_USER_INPUT /
 * EXTERNAL_UNAVAILABLE / OUTCOME_UNKNOWN; null for a transport failure) with its `reason` and `missing`.
 * `unsupported`: the center's schema lacks the operation (an older center): never shown as an empty request.
 */
export class RequestDetailError extends Error {
  readonly code: string | null;
  readonly reason?: string;
  readonly missing?: string[];
  readonly unsupported: boolean;
  /** The center's (or the transport's) own text. */
  readonly detail: string;
  constructor(init: { message: string; detail: string; code?: string | null; reason?: string; missing?: string[]; unsupported?: boolean }) {
    super(init.message);
    this.name = "RequestDetailError";
    this.code = init.code ?? null;
    this.detail = init.detail;
    this.unsupported = init.unsupported ?? false;
    if (init.reason !== undefined) this.reason = init.reason;
    if (init.missing !== undefined) this.missing = init.missing;
  }
}

/** Any thrown value as a `RequestDetailError` (a schema rejection is the "center does not support it yet" one). */
export function toRequestDetailError(e: unknown): RequestDetailError {
  if (e instanceof RequestDetailError) return e;
  const detail = e instanceof Error ? e.message : String(e);
  if (isSchemaRejection(e)) return new RequestDetailError({ message: CENTER_DETAIL_UNSUPPORTED, detail: `center が詳細に未対応です: ${detail}`, unsupported: true });
  const x = e as { code?: unknown; reason?: unknown; missing?: unknown } | null;
  return new RequestDetailError({
    message: detail,
    detail,
    code: typeof x?.code === "string" ? x.code : null,
    ...(typeof x?.reason === "string" ? { reason: x.reason } : {}),
    ...(Array.isArray(x?.missing) ? { missing: x.missing.filter((m): m is string => typeof m === "string") } : {}),
  });
}

type Send = (query: string, variables: Record<string, unknown>) => Promise<unknown>;

async function ask<T>(send: Send, query: string, variables: Record<string, unknown>, field: string): Promise<T> {
  try {
    return ((await send(query, variables)) as Record<string, T>)[field] as T;
  } catch (e) {
    throw toRequestDetailError(e);
  }
}

/** The detail of one request. A center that rejects the document is `unsupported`, never an empty detail. `steps` and `history` are always empty (the center has no source). */
export async function fetchSessionRequest(send: Send, session: string, id: string): Promise<SessionRequestDetail> {
  const got = await ask<Omit<SessionRequestDetail, "steps" | "history">>(send, Q_SESSION_REQUEST, { session, id }, "sessionRequest");
  return { ...got, steps: [], history: [] };
}

/** The content of one artifact (asked each time it is opened, never kept). */
export async function fetchSessionRequestArtifact(send: Send, session: string, id: string, name: string, capability?: string): Promise<SessionRequestArtifact> {
  return ask<SessionRequestArtifact>(send, Q_SESSION_REQUEST_ARTIFACT, { session, id, name, capability: capability ?? null }, "sessionRequestArtifact");
}

/** Deletes one request (and its change). Sent once: a failure is thrown as it is, never sent again. */
export async function deleteSessionRequest(send: Send, session: string, id: string): Promise<DeletedSessionRequest> {
  return ask<DeletedSessionRequest>(send, M_DELETE_SESSION_REQUEST, { session, id }, "deleteSessionRequest");
}
