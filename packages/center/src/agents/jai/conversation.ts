/**
 * JAI の会話の道の supervisor の組み立て（記述表 createConversation）。起動の組み立ての args から start の中身を拾い直す（launch.ts）。
 * 許可の方式は橋に口が無いので渡さない（道具の許可は askBroker が問う）。
 */
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";
import { jaiStartFromArgs } from "./launch.js";
import { JAI_EXECUTABLE } from "./path.js";
import { createJaiConversationSupervisor } from "./supervisor.js";

export function createJaiConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  return createJaiConversationSupervisor({
    session: i.session,
    askBroker: i.askBroker,
    permissionMode: i.permissionMode,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    bridgePath: c?.jaiPath ?? (i.launch ? i.launch.command : JAI_EXECUTABLE),
    cwd: i.cwd,
    env: i.env,
    ...(c?.jaiPrefixArgs ? { prefixArgs: c.jaiPrefixArgs } : {}),
    ...(c?.jaiDriverFactory ? { driverFactory: c.jaiDriverFactory } : {}),
    start: jaiStartFromArgs(i.launch?.args),
    ...(i.resumeSessionId ? { resumeSessionId: i.resumeSessionId } : {}),
    ...(i.firstMessage ? { firstMessage: i.firstMessage, ...(i.onFirstMessage ? { onFirstMessage: i.onFirstMessage } : {}) } : {}),
    onStateChange: i.onStateChange,
    onRestart: i.onRestart,
    onSessionId: i.onSessionId,
    log: i.log,
  });
}
