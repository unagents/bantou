// The types of the MCP Apps host API (docs/design/mcp-apps-host.md, chapter 5) and what the list shows for each answer (chapter 7).
// Pure: no import, so a test can load it without the `~` alias (Nuxt / Tauri).

export type McpAppStatus =
  | "OK" | "UNREACHABLE" | "TIMEOUT" | "AUTH" | "NOT_FOUND" | "PROTOCOL" | "CONFIG_ERROR"
  | "UNSUPPORTED_TRANSPORT" | "NO_UI" | "INVALID_URI" | "INVALID_RESOURCE"
  | "FORBIDDEN" | "STALE" | "CLOSED" | "TOO_LARGE" | "CANCELLED";
export type McpAppCallOrigin = "USER" | "VIEW";
/** `session` omitted = the Center-wide settings; given = the effective connections of that session. */
export interface McpAppTarget { session?: string | null; name: string }

export interface McpAppTool {
  name: string;
  title: string | null;
  description: string | null;
  inputSchema: unknown;
  uiResourceUri: string | null;
  visibility: string[];
  allowed: boolean;
}
export interface McpAppToolsResult {
  status: McpAppStatus;
  httpStatus: number | null;
  serverName: string | null;
  serverVersion: string | null;
  configHash: string;
  tools: McpAppTool[];
}
export interface McpAppResource { uri: string; mimeType: string; html: string; meta: unknown }
export interface McpAppOpenResult { status: McpAppStatus; appSessionId: string | null; configHash: string; tool: McpAppTool | null; resource: McpAppResource | null }
/** `result` is a CallToolResult (content / structuredContent / isError / _meta). */
export interface McpAppCallResult { status: McpAppStatus; result: unknown }
/** `result` is a ReadResourceResult. */
export interface McpAppReadResult { status: McpAppStatus; result: unknown }

/** What the list shows for a connection (chapter 7). `other` = a status the list query is not expected to answer with. */
export type McpAppListKind = "ok" | "unsupported-transport" | "unreachable" | "auth" | "protocol" | "other";
export function mcpAppListKind(status: McpAppStatus): McpAppListKind {
  switch (status) {
    case "OK": return "ok";
    case "UNSUPPORTED_TRANSPORT": return "unsupported-transport";
    case "UNREACHABLE": case "TIMEOUT": case "NOT_FOUND": return "unreachable";
    case "AUTH": case "CONFIG_ERROR": return "auth";
    case "PROTOCOL": return "protocol";
    default: return "other";
  }
}

/** A tool in the list: not allowed by tools.allow / deny, with a UI, or without one. */
export type McpAppToolKind = "denied" | "ui" | "plain";
export const mcpAppToolKind = (t: Pick<McpAppTool, "allowed" | "uiResourceUri">): McpAppToolKind => (!t.allowed ? "denied" : t.uiResourceUri ? "ui" : "plain");
export const MCP_APP_TOOL_KIND_TEXT: Record<McpAppToolKind, string> = { denied: "許可外", ui: "UI 有り", plain: "UI 無し" };

/** The View may call this tool (its visibility has "app"); the Center checks the same and answers FORBIDDEN otherwise. */
export const mcpAppViewMayCall = (t: Pick<McpAppTool, "visibility" | "allowed">): boolean => t.allowed && t.visibility.includes("app");

/** The text shown for a status. It never carries the server's error text, URL, header or key (the Center does not send them). */
export const MCP_APP_STATUS_TEXT: Record<McpAppStatus, string> = {
  OK: "取得できた",
  UNREACHABLE: "接続できない",
  TIMEOUT: "接続できない（時間切れ）",
  NOT_FOUND: "接続できない（見つからない）",
  AUTH: "認証に失敗した",
  CONFIG_ERROR: "認証に失敗した（接続の設定を読めない）",
  PROTOCOL: "server の応答が不正",
  UNSUPPORTED_TRANSPORT: "この種類の接続は UI の表示の対象外",
  NO_UI: "この道具には UI が無い",
  INVALID_URI: "UI の場所（resourceUri）が ui:// でない",
  INVALID_RESOURCE: "UI の resource が不正",
  FORBIDDEN: "許可されていない",
  STALE: "接続の設定が変わった。開き直す",
  CLOSED: "接続は閉じられた。開き直す",
  TOO_LARGE: "大きさの上限を超えた",
  CANCELLED: "中止した",
};
export const mcpAppStatusText = (status: string): string => (MCP_APP_STATUS_TEXT as Record<string, string>)[status] ?? `不明な状態（${status}）`;
