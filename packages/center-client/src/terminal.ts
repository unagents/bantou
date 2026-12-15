// What the center-facing parts still share from the old terminal relay: the safe error type, the session URL, the
// name check and the target selection with its failure text. The relay itself (output stream, input, resize) is gone
// (the terminal path ended in 0.1.102); attachments (`attachment.ts`) build on `createTerminals().getTarget`.

import { centerUrl } from "./events.ts";
import { scrub } from "./mcp.ts";
import { CenterSettingsError, type Target } from "./settings.ts";

export const CONNECT_TIMEOUT_MS = 5_000;
export const POST_TIMEOUT_MS = 10_000;
/** Longest response body written to the log. */
export const LOG_BODY_CHARS = 200;

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

/** An error whose message is safe to show (no token, no userinfo). `status`: HTTP status when one was seen. */
export class TerminalError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "TerminalError";
  }
}

// -- text helpers ------------------------------------------------------------------------

/** A response body for the log: masked first, then cut at `LOG_BODY_CHARS`, newlines folded so it stays one line. */
export function clipBody(body: string, mask: (s: string) => string = (s) => s): string {
  const folded = mask(body).split(/\s+/).filter(Boolean).join(" ");
  if (folded === "") return "(empty body)";
  const chars = [...folded];
  return chars.length <= LOG_BODY_CHARS ? folded : `${chars.slice(0, LOG_BODY_CHARS).join("")}…（全 ${chars.length} 文字）`;
}

// -- requests ----------------------------------------------------------------------------

/**
 * `<origin of the MCP url>/sessions/<name>/<tail>` (the name is percent-encoded as a path segment; userinfo, query and
 * fragment are dropped). Only http(s) is accepted. (terminal.rs `session_url`)
 */
export function sessionUrl(mcpUrl: string, session: string, tail: string): string {
  try {
    const u = new URL(mcpUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("scheme");
    return centerUrl(mcpUrl, ["sessions", session, ...tail.split("/")]).href;
  } catch {
    throw new TerminalError("center の URL が不正");
  }
}

export const SESSION_NAME = /^[A-Za-z0-9_-]+$/;

export function checkSessionName(name: unknown): string {
  if (typeof name !== "string" || !SESSION_NAME.test(name)) throw new TerminalError("session 名は英数字と _ - のみ", 400);
  return name;
}

export interface TerminalsOptions {
  /** Where to connect: `createCenterSettings(...).selectTarget` (token goes only where selectTarget says). */
  getTarget: () => Promise<Target | undefined>;
  fetch?: typeof fetch;
  log?: Logger;
}

/** The target selection of the attachments (`getTarget`): a failure is turned into a `TerminalError` of a safe text. */
export function createTerminals(opts: TerminalsOptions) {
  let known: Target | undefined; // last target seen: its secrets are removed from later failures

  /**
   * A failure of `getTarget`, as a short fixed text. The text of an arbitrary error (a file read, a JSON parse) can carry
   * a part of the stored settings, and the first failure has no known secret to remove, so only our own
   * `CenterSettingsError` message is passed on (scrubbed with the last known target), and for anything else only the error code.
   */
  const targetFailure = (e: unknown): string => {
    if (e instanceof CenterSettingsError) return scrub(e.message, known?.url ?? "", known?.token);
    const code = (e as { code?: unknown } | null)?.code;
    return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? `接続先の選択に失敗 (${code})` : "接続先の選択に失敗";
  };
  /** `getTarget` with its failure turned into a `TerminalError` of that text. */
  const selectTarget = async (): Promise<Target | undefined> => {
    try {
      const t = await opts.getTarget();
      if (t) known = t;
      return t;
    } catch (e) {
      throw new TerminalError(targetFailure(e));
    }
  };

  async function target(): Promise<Target> {
    const t = await selectTarget();
    if (!t) throw new TerminalError("接続先が無い");
    return t;
  }

  return { getTarget: target };
}

export type Terminals = ReturnType<typeof createTerminals>;
