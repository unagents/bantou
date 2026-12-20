import type { AgentWording } from "@agent-hand/bantou-agent-bridge/plugins/shared";
export type { AgentWording };

/** 既定（claude）の語。部品を選ばない文面の既定。語そのものは agents/claude/wording.ts が持つ。 */
import { CLAUDE_WORDING } from "./claude/wording.js";
export { CLAUDE_WORDING };
/** 部品を指定しない時の語（今の動き = claude）。agents/ の外はこの名前で読む。 */
export const DEFAULT_WORDING: AgentWording = CLAUDE_WORDING;
