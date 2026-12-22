/**
 * JAI の会話の道の supervisor の組み立て（記述表 createConversation）。起動の組み立ての args から start の中身を拾い直す（launch.ts）。
 * 子 process は center 自身の `jai-session`（session-child.ts）。その中で jai-tui の SDK が動く（橋の実行 file は探さない）。
 */
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";
import { selfCommand } from "../../status-line.js";
import { jaiChildEnv } from "./sdk.js";
import { createJaiConversationSupervisor } from "./supervisor.js";

/** center 自身の、JAI の会話の子 process の入口（cli.ts）。 */
export const JAI_SESSION_COMMAND = "jai-session";

/** 子を起こす実行 file と引数（center 自身 + `jai-session`）。 */
export function jaiSessionCommand(): { command: string; args: string[] } {
  const [command, ...prefix] = selfCommand();
  return { command: command ?? process.execPath, args: [...prefix, JAI_SESSION_COMMAND] };
}

export function createJaiConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  // test の差し替え（jaiPath）が在る時は、それと jaiPrefixArgs で起こす
  const child = c?.jaiPath ? { command: c.jaiPath, args: c.jaiPrefixArgs ?? [] } : jaiSessionCommand();
  return createJaiConversationSupervisor({
    session: i.session,
    askBroker: i.askBroker,
    permissionMode: i.permissionMode,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    command: child.command,
    args: child.args,
    cwd: i.cwd,
    env: jaiChildEnv(i.env),
    ...(c?.jaiDriverFactory ? { driverFactory: c.jaiDriverFactory } : {}),
    // 起動の組み立てが解決した start をそのまま渡す（argv は読み直さない。Issue #126）
    start: i.launch?.options?.kind === "jai" ? i.launch.options.start : {},
    ...(i.resumeSessionId ? { resumeSessionId: i.resumeSessionId } : {}),
    ...(i.firstMessage ? { firstMessage: i.firstMessage, ...(i.onFirstMessage ? { onFirstMessage: i.onFirstMessage } : {}) } : {}),
    onStateChange: i.onStateChange,
    onRestart: i.onRestart,
    onSessionId: i.onSessionId,
    ...(i.onJaiUsage ? { onUsage: i.onJaiUsage } : {}),
    log: i.log,
  });
}
