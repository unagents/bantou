// Whether an error answer came from the center itself, judged by its shape. A proxy in front of the center (a 502
// with `dial tcp <address>: ...`, an HTML error page) must not reach the browser: only a body in the shape the
// center's route is known to answer passes its text; anything else is replaced by a fixed sentence of the status.
// (packages/center/src/http.ts: MCP answers `rpcError` = `{ jsonrpc: "2.0", error: { code, message }, id: null }`;
// the session routes (input / resize / attachments) answer `sendJson(res, status, { error: "..." })`.)

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The fixed sentence of an error answer that is not the center's own. */
export function statusText(status: number): string {
  return `center が誤りを返した（${status}）`;
}

/** The fixed sentence of a 401: the body never passes. */
export const UNAUTHORIZED_TEXT = "center が認証を断った（token を確かめる）";
/** The fixed sentence of a 403: the body never passes (the center's and the MCP SDK's host check put host:port in it). */
export const FORBIDDEN_TEXT = "center が接続を断った（center の側の Host・Origin の許可を確かめる）";

/**
 * Decided by the HTTP status alone: only another 4xx (400..499 but 401 / 403) may pass the center's own shape.
 * 401, 403, 5xx and any other status (3xx, ...) never pass any of the body, whatever its shape (a proxy in front of
 * the center answers mostly 5xx and its shape cannot be told from the center's). Their fixed sentence, else
 * undefined (another 4xx: the center's own shape may pass its text). Called for an error answer (not a 2xx).
 */
export function fixedStatusText(status: number): string | undefined {
  if (status === 401) return UNAUTHORIZED_TEXT;
  if (status === 403) return FORBIDDEN_TEXT;
  if (status >= 400 && status < 500) return undefined;
  return statusText(status);
}

/** The message of the center's MCP error (`{ jsonrpc: "2.0", error: { code, message }, id }`), else undefined. */
export function centerRpcErrorMessage(body: string): string | undefined {
  const v = parseJson(body);
  if (!isObj(v) || v.jsonrpc !== "2.0" || !isObj(v.error)) return undefined;
  if (!Object.keys(v).every((k) => k === "jsonrpc" || k === "error" || k === "id")) return undefined;
  const { code, message } = v.error;
  if (typeof code !== "number" || !Number.isInteger(code) || typeof message !== "string") return undefined;
  return message;
}

/** The message of a session route's error (`{ "error": "..." }`, no other key), else undefined. */
export function centerRouteErrorMessage(body: string): string | undefined {
  const v = parseJson(body);
  if (!isObj(v) || typeof v.error !== "string" || Object.keys(v).length !== 1) return undefined;
  return v.error;
}

/** A GraphQL answer (`{ errors: [{ message: string, ... }] , ... }`), else false. */
export function isCenterGraphqlErrors(body: string): boolean {
  const v = parseJson(body);
  return (
    isObj(v) &&
    Array.isArray(v.errors) &&
    v.errors.length > 0 &&
    v.errors.every((e) => isObj(e) && typeof e.message === "string")
  );
}
