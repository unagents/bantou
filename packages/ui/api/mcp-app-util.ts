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
  /** The server declares this tool as a direct entry point (`_meta.ui.resourceUri` and `_meta.ui.entrypoints` with type "global"). */
  globalEntrypoint: boolean;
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

/**
 * A `ui://` URI without its query: the screens of one UI resource, compared as a whole and never by a prefix.
 * null = not a plain `ui://<name>/<path>` (no path, a fragment, user info, a port, an escape, a dot segment, an empty segment, a space).
 */
function uiBase(uri: unknown): string | null {
  if (typeof uri !== "string" || uri.length > 2048 || /[#\s\\\u0000-\u001f\u007f]/.test(uri)) return null;
  const base = uri.replace(/\?.*$/, "");
  return /^ui:\/\/[\w.~-]+(\/[\w.~-]+)+$/.test(base) && !/\/\.{1,2}(\/|$)/.test(base) ? base : null;
}

/**
 * #274: the screens bound to an App the user opened by the settings button of its connection: the one the entry point declares and,
 * with `result`, the ones its answer links to (the standard `resource_link` content). The caller gives only the answer of the Host's own
 * run (origin USER); what the View calls, reads or says never adds a screen (docs/adr/0001).
 */
export function mcpAppSettingsScreens(entry: Pick<McpAppTool, "uiResourceUri">, result?: unknown): string[] {
  const r = (result ?? {}) as { content?: unknown; isError?: unknown };
  const links = !r.isError && Array.isArray(r.content) ? r.content.filter((c) => c?.type === "resource_link").map((c) => c.uri) : [];
  return [entry.uiResourceUri, ...links].map(uiBase).filter((u) => u !== null);
}

/**
 * #274: whether a `tools/call` of the View in a settings App runs without "allow this run":
 * the entry point itself, called again with no arguments (back to the list), or a tool only the App may call (visibility is "app" alone)
 * whose UI resource is one of the bound screens. Every other tool is asked for as before.
 */
export function mcpAppSettingsStep(entry: Pick<McpAppTool, "name">, screens: ReadonlySet<string>, tool: McpAppTool, args: unknown): boolean {
  if (!mcpAppViewMayCall(tool)) return false;
  if (tool.name === entry.name) return !!args && typeof args === "object" && !Array.isArray(args) && Object.keys(args).length === 0;
  const uri = uiBase(tool.uiResourceUri);
  return tool.visibility.every((v) => v === "app") && uri !== null && screens.has(uri);
}

/**
 * #290: whether `path` is an auth form of the web's own relay (docs/design/mcp-auth-relay.md chapter 2): the one address the web goes to
 * without asking. The center decides which form; this only keeps the screen from going anywhere else.
 */
export const isMcpAppAuthFormPath = (path: unknown): path is string =>
  typeof path === "string" && /^\/api\/mcp-auth\/(?:common|session\/[A-Za-z0-9_-]+)\/[A-Za-z0-9_-]+\/credential\/form\/[A-Za-z0-9]{1,128}$/.test(path);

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

const SECRET_KEY_RE = /token|secret|password|passwd|authorization|credential|cookie|api[_\-\s]*key|private[_\-\s]*key/i;
const REDACTED_VALUE = "（非表示）";
const MAX_DEPTH = 32;

function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

function isSecretSchema(schema: unknown, key: string): boolean {
  if (!schema || typeof schema !== "object") return false;
  const s = schema as Record<string, unknown>;
  const prop = s.properties && typeof s.properties === "object"
    ? (s.properties as Record<string, unknown>)[key]
    : undefined;
  if (!prop || typeof prop !== "object") return false;
  const p = prop as Record<string, unknown>;
  if (p.writeOnly === true) return true;
  if (typeof p.format === "string" && p.format.toLowerCase() === "password") return true;
  return false;
}

function sanitizeArgs(val: unknown, schema: unknown, depth: number, seen: Set<unknown>): unknown {
  if (depth >= MAX_DEPTH) return "（省略）";
  if (val === null || typeof val !== "object") return val;
  if (seen.has(val)) return "[Circular]";
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      const itemSchema = schema && typeof schema === "object" ? (schema as Record<string, unknown>).items : undefined;
      return val.map((item) => sanitizeArgs(item, itemSchema, depth + 1, seen));
    }
    const res: Record<string, unknown> = {};
    const s = schema && typeof schema === "object" ? (schema as Record<string, unknown>) : undefined;
    const props = s && s.properties && typeof s.properties === "object" ? (s.properties as Record<string, unknown>) : undefined;
    for (const [k, v] of Object.entries(val)) {
      if (isSecretKey(k) || isSecretSchema(schema, k)) {
        res[k] = REDACTED_VALUE;
      } else {
        const childSchema = props ? props[k] : undefined;
        res[k] = sanitizeArgs(v, childSchema, depth + 1, seen);
      }
    }
    return res;
  } finally {
    seen.delete(val);
  }
}

/**
 * Confirm dialog text for tool arguments called by View.
 * Sensitive values are masked based on inputSchema (format: password, writeOnly) and secret key names.
 */
export function mcpAppArgsForConfirm(args: unknown, inputSchema?: unknown): string {
  try {
    if (args === undefined || args === null) return "{}";
    if (typeof args !== "object") {
      return JSON.stringify(args, null, 2) ?? String(args);
    }
    const sanitized = sanitizeArgs(args, inputSchema, 0, new Set());
    return JSON.stringify(sanitized, null, 2) ?? "{}";
  } catch {
    return "{}";
  }
}

/**
 * The direct entry point of a connection (#261): the tool the server declares as one (`globalEntrypoint`), with a UI resource, that is
 * allowed. null when there is none, and also when more than one is declared: which one to open is not decided, so none is chosen.
 */
export function mcpAppDirectEntry(tools: readonly McpAppTool[]): McpAppTool | null {
  const found = tools.filter((t) => t.globalEntrypoint === true && !!t.uiResourceUri && t.allowed === true);
  return found.length === 1 ? found[0]! : null;
}
