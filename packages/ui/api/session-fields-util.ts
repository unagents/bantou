// Asking for the Session fields a center may not know yet: `inputLocked` (0.1.82-) and `agent` + `capabilities` (the agent adapters).
// A center older than a field rejects the whole document with a validation error. Which fields a version knows differs
// (0.1.80 knows neither, 0.1.81 only `inputLocked`, a newer one both). Pure (no Tauri / Nuxt import), tested on its own.
import { isSchemaRejection } from "./session-changes-util";

/** The optional Session fields, in groups that a center knows or does not know together. */
export interface SessionFieldSet {
  /** `inputLocked` */
  inputLocked: boolean;
  /** `agent`, `backgroundKnown` and `capabilities { … }` (the agent adapters come together) */
  agent: boolean;
  /** `tempChat` and `modelExample` inside `capabilities { … }` (asked only with the agent group; a center that rejects the agent group loses this one too) */
  agentExtras?: boolean;
  /** `model` (W32: the session's own model; null = the agent's default) */
  model: boolean;
  /** `effectiveModel` (W38: the model a launch really uses; null = the agent's own default) */
  effectiveModel?: boolean;
  /** `agentId` and `agentName` (W37: the named agent of the session). Optional in the type: a set without it does not ask for them. */
  agentId?: boolean;
  /** `modelId modelLabel modelListed modelSource` (the model rule of the center). Optional: a set without it does not ask for them. */
  modelView?: boolean;
  /** `view` (C3: `conversation` | `terminal`; the conversation view's center). Optional in the type: a set without it does not ask for it. */
  view?: boolean;
}

export const ALL_SESSION_FIELDS: SessionFieldSet = { inputLocked: true, agent: true, agentExtras: true, model: true, effectiveModel: true, agentId: true, view: true, modelView: true };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The center (graphql-yoga / graphql-js) answers HTTP 200 with `errors[0].message = 'Cannot query field "inputLocked" on type "Session".'`
 * and `extensions.code = "GRAPHQL_VALIDATION_FAILED"` for a field it does not know. Any other validation error (another field, an
 * argument) names neither group, so nothing is asked again for it.
 */
export function rejectedSessionFields(e: unknown): (keyof SessionFieldSet)[] {
  if (!isSchemaRejection(e)) return [];
  const m = message(e);
  const out: (keyof SessionFieldSet)[] = [];
  if (/\binputLocked\b/.test(m)) out.push("inputLocked");
  // without the agent group there is no `capabilities` selection, so its extras go with it
  if (/"(agent|capabilities|outputStyle|backgroundKnown)"/.test(m)) out.push("agent", "agentExtras");
  else if (/"(tempChat|modelExample)" on type "AgentCapabilities"/.test(m)) out.push("agentExtras");
  if (/"model" on type "Session"/.test(m)) out.push("model");
  if (/"effectiveModel" on type "Session"/.test(m)) out.push("effectiveModel");
  if (/"(agentId|agentName)" on type "Session"/.test(m)) out.push("agentId");
  if (/"view" on type "Session"/.test(m)) out.push("view");
  if (/"(modelId|modelLabel|modelListed|modelSource)" on type "Session"/.test(m)) out.push("modelView");
  return out;
}

export const isLockFieldRejection = (e: unknown): boolean => rejectedSessionFields(e).includes("inputLocked");

/**
 * Builds `ask(send)`: calls `send(fields)` with every group first; only when the center answers a validation error naming a group
 * that is still asked, calls it again without that group (never twice for the same group, so at most one call more than there are groups),
 * and remembers what the target knows (`key()`, e.g. the endpoint's URL) so later calls send the reduced one at once. A validation
 * error means the document did not run, so a mutation is not executed twice. Any other error is thrown as it is, never asked again.
 * `forget()` drops what was learned (the same URL may now be a newer center: the next call tries every group again).
 */
export function createSessionFieldsFallback(key: () => Promise<string>) {
  const known = new Map<string, SessionFieldSet>();
  async function ask<T>(send: (fields: SessionFieldSet) => Promise<T>): Promise<T> {
    const k = await key();
    let fields = known.get(k) ?? ALL_SESSION_FIELDS;
    for (;;) {
      try {
        return await send(fields);
      } catch (e) {
        const names = rejectedSessionFields(e).filter((n) => fields[n]);
        if (!names.length) throw e;
        fields = { ...fields, ...Object.fromEntries(names.map((n) => [n, false])) };
        known.set(k, fields);
      }
    }
  }
  return Object.assign(ask, { forget: () => known.clear() });
}
