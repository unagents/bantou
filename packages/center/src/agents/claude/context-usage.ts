import { createClaudeUsageSource as createSource } from "@agent-hand/bantou-agent-bridge/plugins/claude/context-usage";
import { makeUsage } from "../../context-usage.js";
export * from "@agent-hand/bantou-agent-bridge/plugins/claude/context-usage";
/** center の makeUsage を渡して plugin の実装を呼ぶ（動きは同じ）。 */
export function createClaudeUsageSource(opts: Omit<Parameters<typeof createSource>[0], "makeUsage">): ReturnType<typeof createSource> {
  return createSource({ ...opts, makeUsage });
}
