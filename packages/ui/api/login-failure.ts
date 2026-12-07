import type { CenterLoginCode, CenterLoginFailureKind } from "../types";

/** The texts claude prints; only an older center (no `reason` in its answer) is told apart by them. */
const INVALID_CODE_TEXT = "Invalid code";
const SAVE_FAILED_TEXT = "Couldn't save your login";

/** Why the login failed: the center's `reason`, or (older center, no `reason` at all) the `error` text. Null when it did not fail. */
export function loginFailureKind(r: Pick<CenterLoginCode, "ok" | "error" | "reason">): CenterLoginFailureKind | null {
  if (r.ok) return null;
  if (r.reason !== undefined) return r.reason ?? "other";
  return r.error === SAVE_FAILED_TEXT ? "save_failed" : r.error === INVALID_CODE_TEXT ? "invalid_code" : "other";
}

/** Keychain-locked failure: from the kind, or (older center) from the text in `loginError`. */
export const isSaveFailedText = (error: string | null | undefined): boolean => error === SAVE_FAILED_TEXT;
