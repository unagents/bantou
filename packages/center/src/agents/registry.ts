import { CLAUDE_CAPABILITIES, createClaudeAdapter, type ClaudeAdapterDeps } from "./claude/adapter.js";
import { CLAUDE_WORDING } from "./claude/wording.js";
import { CODEX_WORDING } from "./codex/wording.js";
import type { AgentWording } from "./wording.js";
import type { AgentCapabilities, AgentId, InteractiveAgentAdapter } from "./types.js";

export { CLAUDE_CAPABILITIES };

export const DEFAULT_AGENT: AgentId = "claude";

/** center が使えるエージェントの一覧の 1 件（GraphQL の agents query の元）。 */
export interface AgentAvailability {
  id: AgentId;
  label: string;
  available: boolean;
  /** 使えない理由（使える時は null）。 */
  reason: string | null;
  capabilities: AgentCapabilities | null;
}

/** この版の center が使えるエージェント。今は claude だけ（codex の部品は別の段で足す）。 */
export function listAgents(): AgentAvailability[] {
  return [{ id: "claude", label: CLAUDE_CAPABILITIES.label, available: true, reason: null, capabilities: CLAUDE_CAPABILITIES }];
}

/** id のエージェントの今の状態。知らない id は使えない（理由つき）。 */
export function agentAvailability(id: AgentId): AgentAvailability {
  return listAgents().find((a) => a.id === id) ?? { id, label: id, available: false, reason: `この版の center では使えないエージェント: ${id}`, capabilities: null };
}

/** この版の center の部品（session ごとに保存されている agent から選ぶ。部品を足す所はここだけ）。 */
export function createAdapters(claude: ClaudeAdapterDeps): Map<AgentId, InteractiveAgentAdapter> {
  return new Map<AgentId, InteractiveAgentAdapter>([["claude", createClaudeAdapter(claude)]]);
}

/** 部品ごとの語（部品を足す所はここだけ）。知らない id は claude（今の動き）。 */
const WORDINGS: Record<AgentId, AgentWording> = { claude: CLAUDE_WORDING, codex: CODEX_WORDING };
export function wordingFor(agent: string | undefined): AgentWording {
  return (agent !== undefined ? WORDINGS[agent] : undefined) ?? CLAUDE_WORDING;
}
