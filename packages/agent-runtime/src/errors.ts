export type AgentRuntimeErrorCode =
  | "unknown_agent"
  | "duplicate_agent"
  | "schema_version_mismatch"
  | "invalid_manifest"
  | "invalid_request"
  | "unsupported_mode"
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
