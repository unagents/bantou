/**
 * claude の会話の道の supervisor の組み立て（記述表 createConversation）。sessions.ts に在った組み立てを移した物で、動きは同じ。
 */
import { join } from "node:path";
import { createConversationSupervisor, type ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";
import { claudeStreamOptsFromArgs } from "./launch.js";

export function createClaudeConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  return createConversationSupervisor({
    session: i.session,
    askBroker: i.askBroker,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    claudePath: c?.claudePath ?? (i.launch ? i.launch.command : (i.configuredExecutable ?? "claude")),
    cwd: i.cwd,
    env: i.env,
    // 起動の引数（TUI と同じ中身）から stream の引数を拾い直す。組み立てが無い時は permission mode だけ
    stream: i.launch ? claudeStreamOptsFromArgs(i.launch.args) : { permissionMode: i.permissionMode },
    ...(c?.prefixArgs ? { prefixArgs: c.prefixArgs } : {}),
    ...(c?.driverFactory ? { driverFactory: c.driverFactory } : {}),
    ...(i.resumeSessionId ? { resumeSessionId: i.resumeSessionId } : {}),
    ...(i.sessionDir ? { sentLog: join(i.sessionDir, "sent-messages.jsonl") } : {}),
    // B12: 起動の指示は最初の発言（from は center）。引数の上限・transcript 待ちは無い
    ...(i.firstMessage ? { firstMessage: i.firstMessage, ...(i.onFirstMessage ? { onFirstMessage: i.onFirstMessage } : {}) } : {}),
    onStateChange: i.onStateChange,
    onRestart: i.onRestart,
    onSessionId: i.onSessionId,
    log: i.log,
  });
}
