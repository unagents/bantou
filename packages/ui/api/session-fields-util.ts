// Asking for `Session.inputLocked` (a center older than the field rejects the whole document with a validation error).
// Pure (no Tauri / Nuxt import), tested on its own.
import { isSchemaRejection } from "./session-changes-util";

/**
 * The center (graphql-yoga / graphql-js) answers HTTP 200 with `errors[0].message = 'Cannot query field "inputLocked" on type "Session".'`
 * and `extensions.code = "GRAPHQL_VALIDATION_FAILED"` for a field it does not know. Any other validation error (another field, an
 * argument) is not this one, so ask again only when the message names `inputLocked`.
 */
export const isLockFieldRejection = (e: unknown): boolean => isSchemaRejection(e) && /\binputLocked\b/.test(e instanceof Error ? e.message : String(e));

/**
 * Builds `ask(withField, withoutField)`: sends the document with `inputLocked`; only when the center answers a validation
 * error, sends the one without it, and remembers that for this target (`key()`, e.g. the endpoint's URL) so later calls send
 * the reduced one at once. Another target is tried with the field again. Any other error is thrown as it is, never asked again
 * (a mutation that failed some other way may have run).
 */
export function createLockFieldFallback(key: () => Promise<string>) {
  const rejected = new Set<string>();
  return async function ask<T>(send: (doc: "with" | "without") => Promise<T>): Promise<T> {
    const k = await key();
    if (rejected.has(k)) return send("without");
    try {
      return await send("with");
    } catch (e) {
      if (!isLockFieldRejection(e)) throw e;
      rejected.add(k);
      return send("without");
    }
  };
}
