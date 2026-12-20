/** center の AgentWording の、codex が埋める項目（center の型へそのまま代入できる形）。 */
export interface CodexWordingShape {
  name: string;
  tool(server: string, name: string): string;
  localSubagent: string;
  background: string;
  continueWord: string;
  note?: string;
}

/** codex の言い方（codex の部品が持つ）。 */
/** codex の MCP の道具名は、server 名と道具名の `-` が `_` になる。 */
export const CODEX_WORDING: CodexWordingShape = {
  name: "codex",
  tool: (server, name) => `mcp__${server.replaceAll("-", "_")}__${name.replaceAll("-", "_")}`,
  localSubagent: "codex のサブエージェント",
  background: "codex の裏の command",
  continueWord: "resume",
  note: "bantou の道具は、最初の一覧に出ない事がある。探してから使う。",
};
