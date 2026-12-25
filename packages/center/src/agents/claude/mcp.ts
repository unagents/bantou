/**
 * claude の MCP の書式。`--mcp-config` の JSON、`${VAR}` の参照の書き方、`mcp__<server>__*` の許可の規則。
 * 本体（mcp-server-def.ts・mcp-session.ts）は、エージェントを問わない MCP の定義と、鍵を環境変数へ移す所だけを持つ。
 */
import { capSessionName } from "../../session-name.js";
import { BANTOU_SERVER_KEY, MEMORY_SERVER_KEY, MESSENGER_SERVER_KEY, MESSENGER_VERSION } from "../../wrapper.js";
import type { McpServerDef, SecretAlloc } from "../../mcp-server-def.js";

export { claudeEnvRef, claudeAllowRule, claudeDenyRule } from "@agent-hand/bantou-agent-bridge/plugins/claude/mcp";
import { claudeAllowRule } from "@agent-hand/bantou-agent-bridge/plugins/claude/mcp";
import { toClaudeEntry as toEntry } from "@agent-hand/bantou-agent-bridge/plugins/claude/mcp";

/** claude の `--mcp-config` に載せる形（headers・env の秘密を `${変数}` へ移す。本体は plugin の toClaudeEntry）。 */
export const toClaudeEntry = (def: McpServerDef, alloc: SecretAlloc): McpServerDef => toEntry(def, alloc);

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
export function mcpConfigOf(url: string | null, session: string, memory?: Record<string, unknown>, extra: Record<string, unknown> = {}): { mcpServers: Record<string, unknown> } {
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
  return { mcpServers };
}

/** `--mcp-config` に渡す JSON 文字列（mcpConfigOf をそのまま文字列にした物）。 */
export function mcpConfigJson(url: string | null, session: string, memory?: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(mcpConfigOf(url, session, memory, extra));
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
