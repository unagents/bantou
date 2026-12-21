/**
 * Named agents across center versions (docs/design/named-agents.md A.5・A.12).
 * A center before 0.1.111 does not know `loginStatus` and the rest: its validation error makes the screen ask again with the old
 * fields only (once per connection), and the new fields are derived from the old `login`.
 */
import { isSchemaRejection } from "./session-changes-util";

export type NamedAgentLogin = "OK" | "NONE" | "UNKNOWN" | "IN_PROGRESS";
export type AgentLoginStatus = "SIGNED_IN" | "NEEDS_LOGIN" | "CHECKING" | "UNAVAILABLE" | "IN_PROGRESS";
export type AgentLoginHome = "TERMINAL" | "OWN";
export type AgentLoginMethod = "BROWSER" | "TOKEN";

/** The new fields of a NamedAgent (always present once normalised). */
export interface NamedAgentLoginFields {
  loginStatus: AgentLoginStatus;
  loginReason: string | null;
  loginExpiresAt: number | null;
  loginHome: AgentLoginHome;
  loginMethod: AgentLoginMethod | null;
  checkedAt: number | null;
}

/** A.12: OK→SIGNED_IN, NONE→NEEDS_LOGIN, UNKNOWN→UNAVAILABLE (reason: not confirmable), IN_PROGRESS→IN_PROGRESS. */
export function statusFromLegacyLogin(login: string | null | undefined): { status: AgentLoginStatus; reason: string | null } {
  switch (login) {
    case "OK": return { status: "SIGNED_IN", reason: null };
    case "NONE": return { status: "NEEDS_LOGIN", reason: "ログインしていない" };
    case "IN_PROGRESS": return { status: "IN_PROGRESS", reason: null };
    default: return { status: "UNAVAILABLE", reason: "確認できない" };
  }
}

/** Fill the new fields of a row from a center that did not send them. A row that has them is returned as it is. */
export function withLoginFields<T extends { login: string; isDefault?: boolean; loginStatus?: AgentLoginStatus }>(a: T): T & NamedAgentLoginFields {
  if (a.loginStatus) {
    const r = a as T & Partial<NamedAgentLoginFields>;
    return { ...a, loginReason: r.loginReason ?? null, loginExpiresAt: r.loginExpiresAt ?? null, loginHome: r.loginHome ?? "OWN", loginMethod: r.loginMethod ?? null, checkedAt: r.checkedAt ?? null } as T & NamedAgentLoginFields;
  }
  const d = statusFromLegacyLogin(a.login);
  return { ...a, loginStatus: d.status, loginReason: d.reason, loginExpiresAt: null, loginHome: a.isDefault ? "TERMINAL" : "OWN", loginMethod: null, checkedAt: null };
}

/**
 * What was learned per center (`key` = the endpoint's URL): a change of the center in the settings asks the new one afresh.
 * `resetNamedAgentCompat` forgets everything: the sessions' stream calls it at every (re)open, as the center at the same URL may
 * have been replaced by another version (updated, or put back).
 */
const states = new Map<string, CompatState>();
export function compatFor(key: string): CompatState {
  let s = states.get(key);
  if (!s) states.set(key, (s = { legacy: false, noColor: false, noModel: false }));
  return s;
}
export const resetNamedAgentCompat = (): void => states.clear();

/**
 * Run `run(legacy)` with the full fields; when the center rejects the schema, remember it and run again with the old fields.
 * `state` is the center's (`compatFor`).
 */
export interface CompatState { legacy: boolean; /** The center is 0.1.112 (it has the colour, not the default model). `false`: not asked yet. Absent: this layer is not used. */ noModel?: boolean; /** The center is 0.1.111 (it has the login fields, not the colour and the new-session default). */ noColor: boolean }
export async function withCompat<T>(state: CompatState, run: (legacy: boolean) => Promise<T>): Promise<T> {
  if (state.legacy) return run(true);
  // Which document this call asks with is decided now: another call may learn `noColor` while this one is in flight (a rejection of the
  // full document is then no sign of an older center than 0.1.111).
  const askedFull = !state.noColor;
  const askedModel = askedFull && state.noModel === false;
  try {
    return await run(false);
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    // 0.1.112's fields first: a 0.1.111 center rejects only the colour and the default, then the older still rejects the login fields too
    if (askedModel) {
      state.noModel = true;
      try {
        return await run(false);
      } catch (e2) {
        if (!isSchemaRejection(e2)) throw e2;
      }
    }
    if (askedFull) {
      state.noColor = true;
      try {
        return await run(false);
      } catch (e2) {
        if (!isSchemaRejection(e2)) throw e2;
      }
    }
    state.legacy = true;
    return run(true);
  }
}

/** The result of a credential paste (never carries the value). */
export interface AgentCredentialResult { ok: boolean; reason: string | null }
export const CREDENTIAL_UNSUPPORTED: AgentCredentialResult = { ok: false, reason: "この center は貼り付けに対応していない" };
