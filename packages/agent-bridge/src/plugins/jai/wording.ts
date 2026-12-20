/** JAI の言い方（語の形は center の AgentWording と同じ。型は center が持つので、ここでは形だけ合わせる）。道具名の書き方と続きの語は橋の作りで決まる（仮説。docs/jai-integration-design.md 5 章）。 */
export const JAI_WORDING = {
  name: "JAI",
  tool: (server: string, name: string): string => `mcp__${server}__${name}`,
  localSubagent: "JAI のサブエージェント",
  background: "JAI の裏の command",
  continueWord: "resume",
  // center の http MCP（session_resession を含む）は JAI に付かない（supervisor の jaiStdioMcp は stdio だけ）
  noResession: true,
};
