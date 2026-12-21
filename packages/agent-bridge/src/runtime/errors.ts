import { AgentRuntimeError } from "@agent-hand/bantou-agent-plugin-contract";
export { AgentRuntimeError, type RunErrorCode, type AgentRuntimeErrorCode } from "@agent-hand/bantou-agent-plugin-contract";

/** plugin の例外を型付きの error に包む（元の例外は cause）。既に型付きならそのまま。 */
export function wrapPluginError(e: unknown, what: string, agentId?: string): AgentRuntimeError {
  if (e instanceof AgentRuntimeError) return e;
  return new AgentRuntimeError("plugin_error", `${what} failed: ${e instanceof Error ? e.message : String(e)}`, agentId, e);
}
