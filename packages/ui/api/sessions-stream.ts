import type { GraphqlClient } from "./graphql-client";
import { S_SESSIONS_CHANGED, S_SESSIONS_CHANGED_NO_CAUSE, S_SESSIONS_CHANGED_NO_DETAIL } from "./graphql-docs";
import type { SessionsChange } from "./sessions";

/** A refusal of the document because the schema has no `detail` on SessionsChange (an older center). */
const isNoDetailError = (message: string | null): boolean => message !== null && /detail/.test(message) && /Cannot query field|Unknown field|validation/i.test(message);
/** Same for `cause` (a center before the model rule). */
const isNoCauseError = (message: string | null): boolean => message !== null && /cause/.test(message) && /Cannot query field|Unknown field|validation/i.test(message);

/**
 * The `sessionsChanged` stream. It asks for `detail` (why a sleep did not happen); if the center's schema does not know it
 * (the desktop can be connected to an older host's center), it opens again without it. Every open is reported once as
 * `{ reason: "changed", name: "" }` — read the list again.
 */
export function subscribeSessionsChanged(client: GraphqlClient, emit: (c: SessionsChange) => void): () => void {
  let stop: (() => void) | undefined;
  let closed = false;
  const open = (doc: string, fallback: boolean): (() => void) => {
    const handlers = {
      onNext: (d: { sessionsChanged: SessionsChange }) => emit(d.sessionsChanged),
      onOpen: () => emit({ reason: "changed", name: "" }),
      onStatus: (_state: "retrying" | "rejected", message: string | null) => {
        if (!fallback || closed) return;
        if (isNoCauseError(message)) {
          stop?.();
          stop = open(S_SESSIONS_CHANGED_NO_CAUSE, true);
        } else if (isNoDetailError(message)) {
          stop?.();
          stop = open(S_SESSIONS_CHANGED_NO_DETAIL, false);
        }
      },
    };
    return client.subscribe<{ sessionsChanged: SessionsChange }>(doc, () => ({}), handlers);
  };
  stop = open(S_SESSIONS_CHANGED, true);
  return () => {
    closed = true;
    stop?.();
  };
}
