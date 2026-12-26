/**
 * JAI の会話の道の supervisor の組み立て（記述表 createConversation）。起動の組み立ての args から start の中身を拾い直す（launch.ts）。
 * 子 process は center 自身の `jai-session`（session-child.ts）。その中で jai-tui の SDK が動く（橋の実行 file は探さない）。
 */
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";
import { selfCommand } from "../../status-line.js";
import { jaiChildEnv } from "./sdk.js";
import { createJaiConversationSupervisor } from "./supervisor.js";
import { createRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentConversation } from "../../conversation/agent-conversation.js";
import { hostDeps } from "../claude/conversation.js";
import { KUROCO_CLOSE_GRACE_MS, KUROCO_CLOSE_TIMEOUT_MS, kurocoAgent, withSessionAttachments } from "../kuroco-conversation.js";

/** center 自身の、JAI の会話の子 process の入口（cli.ts）。 */
export const JAI_SESSION_COMMAND = "jai-session";

/** 子を起こす実行 file と引数（center 自身 + `jai-session`）。 */
export function jaiSessionCommand(): { command: string; args: string[] } {
  const [command, ...prefix] = selfCommand();
  return { command: command ?? process.execPath, args: [...prefix, JAI_SESSION_COMMAND] };
}

export function createJaiConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  // Kuroco の Model で動かす時は、claude・codex と同じく契約の包み（registry）と共通の管理を通す（Issue #135）。
  // 子 process（jai-session）は起こさない。認証は Kuroco の SDK の内側で、ここでは鍵を取り出さない・移さない。
  const k = c?.kuroco;
  if (k) {
    const start = i.launch?.options?.kind === "jai" ? i.launch.options.start : {};
    const reg = createRegistry([{
      manifest: {
        schemaVersion: 1, id: "jai", label: "JAI", transport: "native-sdk",
        capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: false },
        catalog: null,
      },
      create: (deps) => kurocoAgent(withSessionAttachments(k, i.sessionDir))(deps.approval),
    }]);
    return createAgentConversation({
      session: i.session,
      guard: i.guard,
      hub: i.hub,
      budget: i.budget,
      askBroker: i.askBroker,
      ...(i.preflight ? { preflight: i.preflight } : {}),
      agent: (approval) => reg.create("jai", { ...hostDeps(i.log), approval }),
      // 包みの猶予と stop の待ちを adapter の猶予より長くする（猶予超過の run_end を読むため。ここは Kuroco の道だけ）
      closeTimeoutMs: KUROCO_CLOSE_TIMEOUT_MS,
      request: {
        closeGraceMs: KUROCO_CLOSE_GRACE_MS,
        cwd: i.cwd,
        profileRef: "",
        // Kuroco の Model は modelKey で決まる。起動の組み立ての model は、kurocoAgent が model の key の値と照合し、食い違えば起動を断る
        modelValue: start.model ?? null,
        // jaiChildEnv（addon・SDK の場所）は旧い子 process の起動だけの物で、ここへは持ち込まない。利用者の env はそのまま渡し、未対応の時は Kuroco の接続（connect.ts）が明示して断る
        env: Object.fromEntries(Object.entries(i.env).filter((e): e is [string, string] => typeof e[1] === "string")),
        ...(start.instructions ? { instructions: start.instructions } : {}),
        permissionPolicy: { mode: i.permissionMode },
        ...(i.resumeSessionId ? { resumeRef: i.resumeSessionId } : {}),
      },
      ...(i.firstMessage ? { firstMessage: i.firstMessage, onFirstMessage: i.onFirstMessage } : {}),
      onStateChange: i.onStateChange,
      onRestart: i.onRestart,
      onSessionId: i.onSessionId,
      log: i.log,
    });
  }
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
