/**
 * claude の会話の道（記述表 createConversation）。共通の管理（conversation/agent-conversation.ts）+ Claude の対話の plugin
 * （agent-bridge の startInteractive）で動かす。stream の組み立て・process の管理・起こし直しは plugin の側。
 * test の差し替え（claudePath・prefixArgs・driverFactory）は plugin の deps へ渡す。
 */
import { KUROCO_CLOSE_GRACE_MS, KUROCO_CLOSE_TIMEOUT_MS, kurocoAgent, withSessionAttachments } from "../kuroco-conversation.js";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";
import { createRegistry, type AgentDeps, type AgentInstance, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { claudeManifest } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { startInteractive, type InteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/claude/interactive";
import { claudeStreamOptsOf } from "./launch.js";
import { createAgentConversation } from "../../conversation/agent-conversation.js";
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";

/** 本番の deps（interactive は fs.exists と logger だけ使う。cli・credentials は使わない）。 */
export function hostDeps(log: (m: string) => void): AgentDeps {
  const noop = () => undefined;
  return {
    fs: { readFile: async () => "", writeFile: async () => undefined, exists: (p: string) => access(p).then(() => true, () => false), mode: (p: string) => stat(p).then((s) => s.mode & 0o777, () => null) },
    cli: { launch: async () => { throw new Error("not used"); } },
    logger: { debug: noop, info: (m: string) => log(m), warn: (m: string) => log(m), error: (m: string) => log(m) },
    credentials: { resolve: async () => null },
    approval: async () => ({ decision: "deny" }),
  };
}

/** Claude の対話の plugin（会話・一時チャットで共通）。test の差し替え（prefixArgs・driverFactory）と上限は plugin の deps へ。 */
export function claudeInteractivePlugin(o: Pick<InteractiveDeps, "claudePath" | "resolveClaude" | "prefixArgs" | "driverFactory" | "initializeTimeoutMs" | "maxRestarts" | "contextPoll">): AgentPlugin {
  return {
    manifest: claudeManifest,
    create: (deps): AgentInstance => ({
      probe: async () => ({ available: true }),
      start: (request, signal) => startInteractive({ ...deps, ...o }, request, signal),
    }),
  };
}

export function createClaudeConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  const claudePath = c?.claudePath ?? (i.launch ? i.launch.command : (i.configuredExecutable ?? "claude"));
  // 起動の組み立てが解決した型付きの option（TUI と同じ中身）を stream の形へ変換する（argv は読み直さない。Issue #126）。組み立てが無い時は permission mode だけ
  const stream = i.launch?.options?.kind === "claude" ? claudeStreamOptsOf(i.launch.options) : { permissionMode: i.permissionMode };
  const plugin = claudeInteractivePlugin({ claudePath, ...(c?.prefixArgs ? { prefixArgs: c.prefixArgs } : {}), ...(c?.driverFactory ? { driverFactory: c.driverFactory } : {}) });
  // Kuroco の Model で動かす時も、契約の包み（registry）と request の組み立ては同じ物を通す（Issue #135）
  const k = c?.kuroco;
  const reg = createRegistry([k ? { manifest: plugin.manifest, create: (d) => kurocoAgent(withSessionAttachments(k, i.sessionDir))(d.approval) } : plugin]);
  const deps = hostDeps(i.log);
  const conv = createAgentConversation({
    session: i.session,
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    askBroker: i.askBroker,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    agent: (approval) => reg.create("claude", { ...deps, approval }),
    // Kuroco の時だけ、包みの猶予と stop の待ちを adapter の猶予より長くする（猶予超過の run_end を読むため。他の plugin の既定は変えない）
    ...(k ? { closeTimeoutMs: KUROCO_CLOSE_TIMEOUT_MS } : {}),
    request: {
      ...(k ? { closeGraceMs: KUROCO_CLOSE_GRACE_MS } : {}),
      cwd: i.cwd,
      profileRef: "",
      modelValue: stream.model ?? null,
      env: Object.fromEntries(Object.entries(i.env).filter((e): e is [string, string] => typeof e[1] === "string")),
      permissionPolicy: { mode: stream.permissionMode ?? i.permissionMode },
      ...(i.resumeSessionId ? { resumeRef: i.resumeSessionId } : {}),
      providerOptions: {
        claude: {
          ...(stream.appendSystemPrompt ? { appendSystemPrompt: stream.appendSystemPrompt } : {}),
          ...(stream.pluginDirs ? { pluginDirs: stream.pluginDirs } : {}),
          mcpConfig: stream.mcpConfig ?? null,
          settings: stream.settings ?? null,
        },
      },
    },
    ...(i.sessionDir ? { sentLog: join(i.sessionDir, "sent-messages.jsonl") } : {}),
    // B12: 起動の指示は最初の発言（from は center）。引数の上限・transcript 待ちは無い
    ...(i.firstMessage ? { firstMessage: i.firstMessage, ...(i.onFirstMessage ? { onFirstMessage: i.onFirstMessage } : {}) } : {}),
    onStateChange: i.onStateChange,
    onRestart: i.onRestart,
    onSessionId: i.onSessionId,
    log: i.log,
  });
  return conv;
}
