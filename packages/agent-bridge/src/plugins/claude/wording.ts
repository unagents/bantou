import type { AgentWording } from "../shared/wording.js";

/** claude の言い方（claude の部品が持つ）。 */
export const CLAUDE_WORDING: AgentWording = {
  name: "claude",
  tool: (server, name) => `mcp__${server}__${name}`,
  localSubagent: "ローカルのサブエージェント（Agent tool）",
  background: "background 実行（Bash の run_in_background）",
  continueWord: "--continue",
};
