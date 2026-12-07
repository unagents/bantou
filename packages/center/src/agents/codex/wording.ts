import type { AgentWording } from "../wording.js";

/** codex の言い方（codex の部品が持つ）。 */
/** codex の MCP の道具名は、server 名と道具名の `-` が `_` になる。 */
export const CODEX_WORDING: AgentWording = {
  name: "codex",
  tool: (server, name) => `mcp__${server.replaceAll("-", "_")}__${name.replaceAll("-", "_")}`,
  localSubagent: "codex のサブエージェント",
  background: "codex の裏の command",
  continueWord: "resume",
  note: "bantou の道具は、最初の一覧に出ない事がある。探してから使う。",
};
