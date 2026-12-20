/**
 * test 用: Claude の会話を、共通の管理（agent-conversation）+ Claude の対話の plugin（claudeInteractivePlugin）で作る。
 * 旧い createConversationSupervisor と同じ名前・同じ options で呼べる（本番と同じ道を通す為）。
 * 旧い物にあって plugin の道に無い options（onStderr・onCanUseTool・stream）は受けて捨てる。
 */
import { createRegistry, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { InteractiveDeps } from "@agent-hand/bantou-agent-bridge/plugins/claude/interactive";
import { createAgentConversation, type AgentConversation, type AgentConversationOptions } from "../../src/conversation/agent-conversation.js";
import { claudeInteractivePlugin, hostDeps } from "../../src/agents/claude/conversation.js";

export type ClaudeTestConversationOptions = Pick<AgentConversationOptions, "session" | "guard" | "hub" | "budget" | "sentLog" | "firstMessage" | "onFirstMessage" | "askBroker" | "preflight" | "onStateChange" | "onSessionId" | "onRestart" | "now" | "log"> & {
  claudePath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  resumeSessionId?: string;
  initializeTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: InteractiveDeps["driverFactory"];
  contextPoll?: boolean;
  onStderr?: (text: string) => void;
  [ignored: string]: unknown;
};

export function createConversationSupervisor(o: ClaudeTestConversationOptions): AgentConversation {
  const plugin = claudeInteractivePlugin({
    claudePath: o.claudePath,
    ...(o.prefixArgs ? { prefixArgs: o.prefixArgs } : {}),
    ...(o.driverFactory ? { driverFactory: o.driverFactory } : {}),
    ...(o.initializeTimeoutMs !== undefined ? { initializeTimeoutMs: o.initializeTimeoutMs } : {}),
    ...(o.maxRestarts !== undefined ? { maxRestarts: o.maxRestarts } : {}),
    ...(o.contextPoll === false ? { contextPoll: false } : {}),
  });
  const reg = createRegistry([plugin]);
  const request: Omit<RunRequest, "input" | "mode" | "hooks"> = {
    cwd: o.cwd,
    profileRef: "",
    modelValue: null,
    env: Object.fromEntries(Object.entries(o.env).filter((e): e is [string, string] => typeof e[1] === "string")),
    permissionPolicy: { mode: "default" },
    ...(o.resumeSessionId ? { resumeRef: o.resumeSessionId } : {}),
    providerOptions: { claude: { mcpConfig: null, settings: null } },
  };
  return createAgentConversation({
    session: o.session, guard: o.guard, hub: o.hub, budget: o.budget,
    agent: (approval) => reg.create("claude", { ...hostDeps(o.log ?? (() => {})), approval }),
    request,
    ...(o.sentLog ? { sentLog: o.sentLog } : {}),
    ...(o.firstMessage ? { firstMessage: o.firstMessage } : {}),
    ...(o.onFirstMessage ? { onFirstMessage: o.onFirstMessage } : {}),
    ...(o.askBroker ? { askBroker: o.askBroker } : {}),
    ...(o.preflight ? { preflight: o.preflight } : {}),
    ...(o.onStateChange ? { onStateChange: o.onStateChange } : {}),
    ...(o.onSessionId ? { onSessionId: o.onSessionId } : {}),
    ...(o.onRestart ? { onRestart: o.onRestart } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
}
