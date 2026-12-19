import type { AgentWording } from "../wording.js";

/** JAI の言い方（JAI の部品が持つ）。道具名の書き方と続きの語は橋の作りで決まる（仮説。docs/jai-integration-design.md 5 章）。 */
export const JAI_WORDING: AgentWording = {
  name: "JAI",
  tool: (server, name) => `mcp__${server}__${name}`,
  localSubagent: "JAI のサブエージェント",
  background: "JAI の裏の command",
  continueWord: "resume",
  // center の http MCP（session_resession を含む）は JAI に付かない（supervisor.ts の jaiStdioMcp は stdio だけ）
  noResession: true,
};
