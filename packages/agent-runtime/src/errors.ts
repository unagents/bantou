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
  | "run_closed";

export class AgentRuntimeError extends Error {
  readonly code: AgentRuntimeErrorCode;
  readonly agentId?: string;
  constructor(code: AgentRuntimeErrorCode, message: string, agentId?: string) {
    super(message);
    this.name = "AgentRuntimeError";
    this.code = code;
    this.agentId = agentId;
  }
}
