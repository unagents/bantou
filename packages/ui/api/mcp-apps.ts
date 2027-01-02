// The MCP Apps host API of the Center (docs/design/mcp-apps-host.md, chapter 5). Listing and opening never call a tool: a tool is
// called only by `callMcpAppTool`. An older center without the API: `fetchMcpAppTools` answers null (the list is not shown, no error).
import { graphql } from "./graphql";
import { isSchemaRejection } from "./session-changes-util";
import { M_MCP_APP_CALL_TOOL, M_MCP_APP_CANCEL, M_MCP_APP_CLOSE, M_MCP_APP_OPEN, M_MCP_APP_OPEN_SETTINGS, M_MCP_APP_READ_RESOURCE, M_MCP_APP_AUTH_PAGE, Q_MCP_APP_TOOLS } from "./mcp-app-docs";
import type { McpAppCallOrigin, McpAppCallResult, McpAppOpenResult, McpAppReadResult, McpAppTarget, McpAppToolsResult } from "./mcp-app-util";

export * from "./mcp-app-docs";
export * from "./mcp-app-util";

const targetVar = (t: McpAppTarget) => (t.session ? { session: t.session, name: t.name } : { name: t.name });

/** The tools of a connection (initialize + tools/list only). null = this center does not have the MCP Apps host (older). */
export async function fetchMcpAppTools(target: McpAppTarget): Promise<McpAppToolsResult | null> {
  try {
    return (await graphql.request<{ mcpAppTools: McpAppToolsResult }>(Q_MCP_APP_TOOLS, { target: targetVar(target) })).mcpAppTools;
  } catch (e) {
    if (isSchemaRejection(e)) return null;
    throw e;
  }
}
/** Opens the connection and reads the tool's UI resource. Does not call the tool. `settingsOnly` (the web, #290): the center opens the direct entry point only. */
export const openMcpApp = async (target: McpAppTarget, toolName: string, settingsOnly = false) =>
  (await graphql.request<{ mcpAppOpen: McpAppOpenResult }>(settingsOnly ? M_MCP_APP_OPEN_SETTINGS : M_MCP_APP_OPEN, { target: targetVar(target), toolName })).mcpAppOpen;
export const callMcpAppTool = async (appSessionId: string, callId: string, name: string, args: unknown, origin: McpAppCallOrigin) =>
  (await graphql.request<{ mcpAppCallTool: McpAppCallResult }>(M_MCP_APP_CALL_TOOL, { appSessionId, callId, name, arguments: args ?? null, origin })).mcpAppCallTool;
export const readMcpAppResource = async (appSessionId: string, uri: string) =>
  (await graphql.request<{ mcpAppReadResource: McpAppReadResult }>(M_MCP_APP_READ_RESOURCE, { appSessionId, uri })).mcpAppReadResource;
export const cancelMcpAppCall = async (appSessionId: string, callId: string) =>
  (await graphql.request<{ mcpAppCancel: boolean }>(M_MCP_APP_CANCEL, { appSessionId, callId })).mcpAppCancel;
/** #290: where the web opens the auth form the View asks to open, or null (not such a form, or an older center: the link is asked for as before). */
export async function mcpAppAuthPage(appSessionId: string, url: string): Promise<string | null> {
  try {
    return (await graphql.request<{ mcpAppAuthPage: string | null }>(M_MCP_APP_AUTH_PAGE, { appSessionId, url })).mcpAppAuthPage;
  } catch {
    return null;
  }
}
export const closeMcpApp = async (appSessionId: string) =>
  (await graphql.request<{ mcpAppClose: boolean }>(M_MCP_APP_CLOSE, { appSessionId })).mcpAppClose;
