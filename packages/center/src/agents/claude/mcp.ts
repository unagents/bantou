/**
 * claude の MCP の書式。`--mcp-config` の JSON、`${VAR}` の参照の書き方、`mcp__<server>__*` の許可の規則。
 * 本体（mcp-server-def.ts・mcp-session.ts）は、エージェントを問わない MCP の定義と、鍵を環境変数へ移す所だけを持つ。
 */
import { capSessionName } from "../../session-name.js";
import { BANTOU_SERVER_KEY, MEMORY_SERVER_KEY, MESSENGER_SERVER_KEY, MESSENGER_VERSION } from "../../wrapper.js";
import { CLAUDE_WORDING } from "../wording.js";
import type { McpServerDef, SecretAlloc } from "../../mcp-server-def.js";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 環境変数の参照の書き方（claude が起動時に展開する）。 */
export const claudeEnvRef = (name: string): string => "${" + name + "}";

/** server の全 tool の許可の規則（permissions.allow）。 */
export const claudeAllowRule = (server: string): string => CLAUDE_WORDING.tool(server, "*");

/** server の tool 1 つ（末尾が * の名前は前方一致）の拒否の規則（permissions.deny）。 */
export const claudeDenyRule = (server: string, tool: string): string => CLAUDE_WORDING.tool(server, tool.endsWith("*") ? tool.slice(0, -1) + "*" : tool);

/**
 * claude の `--mcp-config` に載せる形。書いた項目はそのまま。ただし headers と env の値は、`${…}` を含まない物だけ
 * session の claude の env の変数（alloc）へ移し、`${変数}` の参照を書く（claude が起動時に展開するので、server へ届く値は書いた値と同じ。
 * argv（ps）・status・log に値を出さないため）。`${…}` を含む値は利用者が環境変数を指したものなので、そのまま渡す。
 */
export function toClaudeEntry(def: McpServerDef, alloc: SecretAlloc): McpServerDef {
  const out: McpServerDef = structuredClone(def);
  for (const key of ["headers", "env"] as const) {
    const m = out[key];
    if (!isRec(m)) continue;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m)) next[k] = typeof v === "string" && v !== "" && !v.includes("${") ? claudeEnvRef(alloc.put(v)) : v;
    out[key] = next;
  }
  return out;
}

/**
 * --mcp-config に渡す JSON 文字列。
 * - messenger: capSessionName(session)（`<session>-cap`）を peer 名（AGENT_MESSENGER_NAME）にした agent-messenger の stdio MCP。常に付ける。
 *   bantou の X-Bantou-Session と memory の X-Agent-Id は内部の識別子なので session 名のまま。
 *   broker は client が自分で解決する（env → config → UDP 発見）ので指名しない。
 * - bantou: token は ${BANTOU_SESSION_TOKEN} のまま（claude が環境変数から展開する）。url が無い時は付けない。
 * - extra: 保存した MCP の接続（共通 + その session の追加。鍵は ${…} の参照だけ）。名前が上の物と重なれば上の物が勝つ。
 * - memory: 外部記憶の設定がある時だけ付ける（mcp-session.ts の memoryEntry が作った entry。普通の MCP の設定の形のまま、
 *   headers・env の値は ${…} の参照にして実値は env で渡す）。
 */
export function mcpConfigJson(url: string | null, session: string, memory?: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  // 保存した接続（mcp-session.ts）。center の組み立てる entry と同じ名前は center の側が勝つ（下で上書きする）
  const mcpServers: Record<string, unknown> = {
    ...extra,
    [MESSENGER_SERVER_KEY]: {
      type: "stdio",
      command: "npx",
      args: ["-y", `@unagents/messenger@${MESSENGER_VERSION}`, "mcp"],
      env: { AGENT_MESSENGER_NAME: capSessionName(session), AGENT_MESSENGER_CLIENT_SPEC: MESSENGER_VERSION },
    },
  };
  if (url) {
    mcpServers[BANTOU_SERVER_KEY] = {
      type: "http",
      url,
      headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", "X-Bantou-Session": session },
    };
  }
  if (memory) mcpServers[MEMORY_SERVER_KEY] = memory;
  return JSON.stringify({ mcpServers });
}

/**
 * --settings の permissions.allow に入れる、bantou 自身の MCP tool の許可。書式は公式 docs（permissions の MCP 節）の
 * `mcp__<server>__*`（server の全 tool）。server 名は --mcp-config の entry 名と同じ。
 * - bantou-messenger: 常に付ける（mcpConfigJson が常に付ける）
 * - bantou: 窓口がある時だけ（mcpConfigJson が url 無しで付けない時は入れない）
 * - memory: 外部記憶がある時だけ
 */
export function bantouAllowRules(opts: { bantou: boolean; memory: boolean; extra?: string[] }): string[] {
  return [
    ...(opts.extra ?? []),
    claudeAllowRule(MESSENGER_SERVER_KEY),
    ...(opts.bantou ? [claudeAllowRule(BANTOU_SERVER_KEY)] : []),
    ...(opts.memory ? [claudeAllowRule(MEMORY_SERVER_KEY)] : []),
  ];
}
