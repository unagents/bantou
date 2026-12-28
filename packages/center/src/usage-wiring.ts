import type { AgentEventHub } from "./agents/events-hub.js";
import { createClaudeUsageSource, isClaudeKind } from "./agents/registry.js";
import { createContextUsageTracker, jaiKeyField, type ContextUsageTracker, type UsageTarget } from "./context-usage.js";
import type { SessionInfo } from "./sessions.js";
import { sessionCwd } from "./project-repo/cwd.js";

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
  /** 使用量を橋（stream の usage）だけから受ける session（会話の session。B16）。claude の元（statusLine・transcript の末尾）を読まない。 */
  bridged?: (name: string) => boolean;
}): { contextUsage: ContextUsageTracker; claudeUsage: ReturnType<typeof createClaudeUsageSource> } {
  const targets = (): UsageTarget[] =>
    opts
      .list()
      .filter((s) => s.source === "session")
      .map((s) => ({ name: s.name, path: sessionCwd(s), startedAt: s.startedAt, running: s.state === "starting" || s.state === "connected", freshStart: !isClaudeKind(s.agent), ...jaiKeyField(s.agent, s.model) }));
  const contextUsage = createContextUsageTracker({ targets, onChange: opts.publishContext });
  contextUsage.attach(opts.agentEvents);
  const raw = createClaudeUsageSource({
    targets: () => (opts.bridged ? targets().filter((t) => !opts.bridged?.(t.name)) : targets()),
    emit: (name, e) => opts.agentEvents.publish(name, [e]),
    afterPoll: () => contextUsage.sweep(),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.configDir ? { configDir: opts.configDir } : {}),
  });
  // 会話の session は statusLine も受けない（B16。-p では呼ばれないが念のため）
  const bridged = opts.bridged;
  const claudeUsage = bridged ? { ...raw, applyStatusLine: (name: string, payload: unknown, startedAt: string | null) => (bridged(name) ? false : raw.applyStatusLine(name, payload, startedAt)) } : raw;
  return { contextUsage, claudeUsage };
}
