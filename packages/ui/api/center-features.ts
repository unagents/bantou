// UI8: whether the center this client talks to has the conversation view (`protocolFeatures` has `conversation-v1`, C3; 設計 3.3).
// A center older than C3 has no `protocolFeatures` field and rejects the document ("Cannot query field ..."): it is an old center.
// Pure (no Tauri / Nuxt import), tested on its own; the request is handed in.
import { isSchemaRejection } from "./session-changes-util";

export const CONVERSATION_FEATURE = "conversation-v1";
export const Q_CENTER_FEATURES = `query CenterFeatures { centerVersion { protocolFeatures } }`;

/** `true`: the center has the conversation view. `false`: it is old (no field, or no `conversation-v1`). `null`: unknown (could not ask). */
export type ConversationSupport = boolean | null;

/** Reads the answer of `Q_CENTER_FEATURES`. */
export function supportsConversation(answer: { centerVersion?: { protocolFeatures?: unknown } | null } | null | undefined): boolean {
  const f = answer?.centerVersion?.protocolFeatures;
  return Array.isArray(f) && f.includes(CONVERSATION_FEATURE);
}

/** Asks the center; a validation error (the field is unknown) means an old center, any other error (unreachable) is unknown. */
export async function conversationSupport(request: (doc: string) => Promise<unknown>): Promise<ConversationSupport> {
  try {
    return supportsConversation((await request(Q_CENTER_FEATURES)) as Parameters<typeof supportsConversation>[0]);
  } catch (e) {
    return isSchemaRejection(e) ? false : null;
  }
}
