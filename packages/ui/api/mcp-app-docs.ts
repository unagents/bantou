// The GraphQL documents of the MCP Apps host (docs/design/mcp-apps-host.md, chapter 5). Pure strings: no import, so a test can load
// them without the `~` alias (Nuxt / Tauri).
const TOOL = "name title description inputSchema uiResourceUri visibility allowed globalEntrypoint";
export const Q_MCP_APP_TOOLS = `query McpAppTools($target: McpAppTargetInput!) { mcpAppTools(target: $target) { status httpStatus serverName serverVersion configHash tools { ${TOOL} } } }`;
export const M_MCP_APP_OPEN = `mutation McpAppOpen($target: McpAppTargetInput!, $toolName: String!) { mcpAppOpen(target: $target, toolName: $toolName) { status appSessionId configHash tool { ${TOOL} } resource { uri mimeType html meta } } }`;
/** #290: the open of the web. The argument is written only here: an older center refuses a document that has it. */
export const M_MCP_APP_OPEN_SETTINGS = M_MCP_APP_OPEN.replace("toolName: $toolName)", "toolName: $toolName, settingsOnly: true)");
/** #290 / #286: the page of the web's own relay for an auth form this App session was given, once per form. An older center refuses the document. */
export const M_MCP_APP_AUTH_PAGE = `mutation McpAppAuthPage($appSessionId: ID!, $url: String!) { mcpAppAuthPage(appSessionId: $appSessionId, url: $url) }`;
export const M_MCP_APP_CALL_TOOL = `mutation McpAppCallTool($appSessionId: ID!, $callId: ID!, $name: String!, $arguments: JSON, $origin: McpAppCallOrigin!) { mcpAppCallTool(appSessionId: $appSessionId, callId: $callId, name: $name, arguments: $arguments, origin: $origin) { status result } }`;
export const M_MCP_APP_READ_RESOURCE = `mutation McpAppReadResource($appSessionId: ID!, $uri: String!) { mcpAppReadResource(appSessionId: $appSessionId, uri: $uri) { status result } }`;
export const M_MCP_APP_CANCEL = `mutation McpAppCancel($appSessionId: ID!, $callId: ID!) { mcpAppCancel(appSessionId: $appSessionId, callId: $callId) }`;
export const M_MCP_APP_CLOSE = `mutation McpAppClose($appSessionId: ID!) { mcpAppClose(appSessionId: $appSessionId) }`;
