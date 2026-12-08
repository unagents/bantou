import type { AgentEventHub } from "./agents/events-hub.js";
import { createClaudeUsageSource, isDefaultAgent } from "./agents/registry.js";
import { createContextUsageTracker, type ContextUsageTracker, type UsageTarget } from "./context-usage.js";
import type { SessionInfo } from "./sessions.js";

/**
 * 使用量の配線（daemon.ts が使う。test も同じ物を通す）。
 * 注意: ここで作る contextUsage.get は SessionManager の info()（= sessions.list()）の中から呼ばれる。
 * get から sessions.list() を呼ぶと無限再帰になるので、起動の時刻と freshStart は info() が渡す（context-usage.ts）。
 * targets（sessions.list() を呼ぶ）は、event の受け取り・定期の sweep・claude の元の読み取りだけが使う。
 */
export function wireContextUsage(opts: {
  agentEvents: AgentEventHub;
  list: () => SessionInfo[];
  publishContext: (name: string) => void;
  model?: string;
  log?: (msg: string) => void;
  configDir?: string;
}): { contextUsage: ContextUsageTracker; claudeUsage: ReturnType<typeof createClaudeUsageSource> } {
  const targets = (): UsageTarget[] =>
    opts
      .list()
      .filter((s) => s.source === "session")
      .map((s) => ({ name: s.name, path: s.path, startedAt: s.startedAt, running: s.state === "starting" || s.state === "connected", freshStart: !isDefaultAgent(s.agent) }));
  const contextUsage = createContextUsageTracker({ targets, onChange: opts.publishContext });
  contextUsage.attach(opts.agentEvents);
  const claudeUsage = createClaudeUsageSource({
    targets,
    emit: (name, e) => opts.agentEvents.publish(name, [e]),
    afterPoll: () => contextUsage.sweep(),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.configDir ? { configDir: opts.configDir } : {}),
  });
  return { contextUsage, claudeUsage };
}
