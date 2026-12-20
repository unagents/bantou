/** Registration constants of the bantou protocol (messenger/protocol.json) and shared patterns. */

/**
 * agent-messenger protocol registration (messenger/protocol.json) used in `meta` of send / listPeers.
 * Keep in sync with messenger/protocol.json.
 */
export const MESSENGER_PROTOCOL = { protocol: "bantou", version: "2.5.0" } as const;

/**
 * Are two messenger protocol versions compatible? Same major and same minor = compatible (a patch difference is passed:
 * a patch release does not change the wire shape). Anything else, or a malformed string (empty, non-numeric, missing
 * part, leading "v", pre-release / build suffix) = false.
 */
export function isProtocolCompatible(a: string | undefined, b: string | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const re = /^(\d+)\.(\d+)\.(\d+)$/;
  const x = re.exec(a);
  const y = re.exec(b);
  if (!x || !y) return false;
  return Number(x[1]) === Number(y[1]) && Number(x[2]) === Number(y[2]);
}

/**
 * Claude model name ("sonnet", "opus", "claude-sonnet-5-5", "opus[1m]" ...) of `launch`.
 * Never starts with '-' (it ends up in an argument).
 */
export const MODEL_PATTERN = /^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$/;

/** A string matching MODEL_PATTERN. */
export function isValidModel(v: unknown): v is string {
  return typeof v === "string" && MODEL_PATTERN.test(v);
}

/** Plugin id (2.5.0): the same range as the id of an agent-bridge runtime manifest, at most PLUGIN_ID_MAX_LENGTH characters. */
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]*$/;
export const PLUGIN_ID_MAX_LENGTH = 64;

/** A plugin id: a string matching PLUGIN_ID_PATTERN, 1-64 characters. */
export function isValidPluginId(v: unknown): v is string {
  return typeof v === "string" && v.length <= PLUGIN_ID_MAX_LENGTH && PLUGIN_ID_PATTERN.test(v);
}

/** Model id of a plugin's catalog (2.5.0): the characters of MODEL_PATTERN (never starts with '-'), at most MODEL_ID_MAX_LENGTH characters. */
export const MODEL_ID_MAX_LENGTH = 200;

/** A catalog model id: matches MODEL_PATTERN, 1-200 characters. */
export function isValidModelId(v: unknown): v is string {
  return typeof v === "string" && v.length <= MODEL_ID_MAX_LENGTH && MODEL_PATTERN.test(v);
}

/** Limits of `workerCapabilities` (2.5.0). */
export const CAPABILITY_MAX_AGENTS = 16;
export const CAPABILITY_MAX_MODELS = 200;
export const CAPABILITY_LABEL_MAX_LENGTH = 200;
