import { createContextUsageTracker, type UsageTarget } from "../../src/context-usage.js";
import { createClaudeUsageSource } from "../../src/agents/claude/context-usage.js";
import { createAgentEventHub } from "../../src/agents/events-hub.js";
import type { Logger } from "../../src/log.js";

/** 部品の元（claude の statusLine と記録）と、本体の受け口（usage event）をつないだ形。以前の追跡と同じ口で試せる。 */
export function createWiredUsageTracker(opts: {
  targets: () => UsageTarget[];
  onChange: (name: string) => void;
  model?: string;
  configDir?: string;
  intervalMs?: number;
  log?: Logger;
}) {
  const hub = createAgentEventHub();
  const core = createContextUsageTracker({ targets: opts.targets, onChange: opts.onChange });
  core.attach(hub);
  const { onChange: _o, ...rest } = opts;
  const source = createClaudeUsageSource({ ...rest, emit: (n, e) => hub.publish(n, [e]), beforePoll: () => core.sweep() });
  return { ...source, get: core.get };
}
