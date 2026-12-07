/**
 * エージェントごとの言い方（文面を組み立てる時の語）。本体の文面（system 指示・道具の説明・依頼の文・知らせ）は、
 * claude の言い方を直に書かず、session のエージェントのこの語から組み立てる。使う項目だけを持つ。
 */
export interface AgentWording {
  /** 文中で呼ぶ名前（「claude の側の名前は…」）。 */
  name: string;
  /** 道具の名前の書き方（server の名前と道具名 → 文字列）。 */
  tool(server: string, name: string): string;
  /** ローカルのサブエージェントの呼び方。 */
  localSubagent: string;
  /** 裏で動かす方法の呼び方。 */
  background: string;
  /** 続きの起動（会話を引き継ぐ起動）の言い方。「<これ> 無し」で新しい会話を表す。 */
  continueWord: string;
  /** そのエージェントだけの添え書き（system 指示の道具の節に 1 行足す）。 */
  note?: string;
}

export const CLAUDE_WORDING: AgentWording = {
  name: "claude",
  tool: (server, name) => `mcp__${server}__${name}`,
  localSubagent: "ローカルのサブエージェント（Agent tool）",
  background: "background 実行（Bash の run_in_background）",
  continueWord: "--continue",
};

/** codex の MCP の道具名は、server 名と道具名の `-` が `_` になる。 */
export const CODEX_WORDING: AgentWording = {
  name: "codex",
  tool: (server, name) => `mcp__${server.replaceAll("-", "_")}__${name.replaceAll("-", "_")}`,
  localSubagent: "codex のサブエージェント",
  background: "codex の裏の command",
  continueWord: "resume",
  note: "bantou の道具は、最初の一覧に出ない事がある。探してから使う。",
};

/** エージェントの id の語。知らない id は claude（今の動き）。 */
export function wordingFor(agent: string | undefined): AgentWording {
  return agent === "codex" ? CODEX_WORDING : CLAUDE_WORDING;
}
