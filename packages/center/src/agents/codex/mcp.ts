// 実体は agent-bridge/src/plugins/codex/mcp.ts。center の物（`${VAR}` の展開・server 名の規則）をここで渡す。
import { toCodexMcp as pluginToCodexMcp, type CodexMcpResult } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { SERVER_ENTRY_NAME, expandEnvRefs, type McpServerDef } from "../../mcp-server-def.js";

export {
  CODEX_SECRET_ENV_PREFIX,
  SHELL_ENV_EXCLUDE_PATTERNS,
  SHELL_ENV_EXCLUDE_PATTERN,
  APPROVED_SERVER_NAMES,
  MCP_STARTUP_TIMEOUT_SEC,
  type CodexMcpResult,
} from "@agent-hand/bantou-agent-bridge/plugins/codex";

export function toCodexMcp(mcp: Record<string, McpServerDef>, env: Record<string, string | undefined>): CodexMcpResult {
  return pluginToCodexMcp(mcp, env, { expandEnvRefs, serverEntryName: SERVER_ENTRY_NAME });
}
