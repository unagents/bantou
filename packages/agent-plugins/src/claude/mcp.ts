/**
 * claude の MCP の書式（`--mcp-config` の JSON・`${VAR}` の参照・`mcp__<server>__*` の許可の規則）。対話・worker の両方がこれだけを使う。
 * center の物（McpServerDef・session 名・wrapper）は引数で受ける。
 */
import type { McpServerDef } from "@agent-hand/bantou-agent-runtime";
import { CLAUDE_WORDING } from "./wording.js";

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** McpServerDef[] → `--mcp-config` の値。stdio は claude の既定の型なので type を書かない。 */
export function buildMcpConfig(defs: McpServerDef[]): string {
  const mcpServers: Record<string, unknown> = {};
  for (const d of defs) {
    mcpServers[d.name] = d.type === "stdio"
      ? { command: d.command, ...(d.args ? { args: d.args } : {}), ...(d.env ? { env: d.env } : {}) }
      : { type: d.type, url: d.url, ...(d.headers ? { headers: d.headers } : {}) };
  }
  return JSON.stringify({ mcpServers });
}

/** 環境変数の参照の書き方（claude が起動時に展開する）。 */
export const claudeEnvRef = (name: string): string => "${" + name + "}";

/** server の全 tool の許可の規則（permissions.allow）。 */
export const claudeAllowRule = (server: string): string => CLAUDE_WORDING.tool(server, "*");

/** server の tool 1 つ（末尾が * の名前は前方一致）の拒否の規則（permissions.deny）。 */
export const claudeDenyRule = (server: string, tool: string): string => CLAUDE_WORDING.tool(server, tool.endsWith("*") ? tool.slice(0, -1) + "*" : tool);

/**
 * headers・env の値のうち `${…}` を含まない物を alloc で env の変数へ移し、`${変数}` の参照に替えた複製を返す。
 */
export function toClaudeEntry<T extends { headers?: unknown; env?: unknown }>(def: T, alloc: { put(v: string): string }): T {
  const out: T = structuredClone(def);
  for (const key of ["headers", "env"] as const) {
    const m = out[key];
    if (!isRec(m)) continue;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m)) next[k] = typeof v === "string" && v !== "" && !v.includes("${") ? claudeEnvRef(alloc.put(v)) : v;
    (out as Record<string, unknown>)[key] = next;
  }
  return out;
}
