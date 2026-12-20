/** 結果の error と、probe の「使えない理由」に共通の code。 */
export type RunErrorCode =
  | "auth_missing"
  | "permission_denied"
  | "unsupported_platform"
  | "executable_missing"
  | "session_missing"
  | "timed_out"
  | "crashed"
  | "output_invalid"
  | "provider_error";

export type AgentRuntimeErrorCode =
  | "unknown_agent"
  | "duplicate_agent"
  | "schema_version_mismatch"
  | "invalid_manifest"
  | "invalid_request"
  | "unsupported_mode"
  | "unsupported_operation"
  | "run_closed"
  | "not_running"
  | "turn_starting"
  | "plugin_error";

export class AgentRuntimeError extends Error {
  readonly code: AgentRuntimeErrorCode;
  readonly agentId?: string;
  /** interrupt の not_running で、止める指示を相手へ渡していない時だけ true（起動の途中で、渡す相手の turn がまだ無い）。待機中（止める turn が無い）と分ける */
  undelivered?: true;
  constructor(code: AgentRuntimeErrorCode, message: string, agentId?: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "AgentRuntimeError";
    this.code = code;
    this.agentId = agentId;
  }
}

/** plugin の例外を型付きの error に包む（元の例外は cause）。既に型付きならそのまま。 */
export function wrapPluginError(e: unknown, what: string, agentId?: string): AgentRuntimeError {
  if (e instanceof AgentRuntimeError) return e;
  return new AgentRuntimeError("plugin_error", `${what} failed: ${e instanceof Error ? e.message : String(e)}`, agentId, e);
}
