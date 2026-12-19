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
  /** 真 = この agent には session_resession（center の http MCP）が付かない。引継ぎは center が履歴から作る代替で担う（handoff-fallback.ts）。system 指示も呼べと書かない。 */
  noResession?: boolean;
  /** そのエージェントだけの添え書き（system 指示の道具の節に 1 行足す）。 */
  note?: string;
}

/** 既定（claude）の語。部品を選ばない文面の既定。語そのものは agents/claude/wording.ts が持つ。 */
import { CLAUDE_WORDING } from "./claude/wording.js";
export { CLAUDE_WORDING };
/** 部品を指定しない時の語（今の動き = claude）。agents/ の外はこの名前で読む。 */
export const DEFAULT_WORDING: AgentWording = CLAUDE_WORDING;
