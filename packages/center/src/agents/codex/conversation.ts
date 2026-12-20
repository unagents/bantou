/**
 * codex の会話の道の supervisor の組み立て（記述表 createConversation）と、起動前の関門で使う codex の信頼の記録の読み（記述表 launchTrust）。
 * sessions.ts に在った codexThreadOf・codexConversation と組み立てを移した物で、動きは同じ。
 */
import { join } from "node:path";
import { startInteractive } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createAgentConversation } from "../../conversation/agent-conversation.js";
import { createAttachmentMatcher, codexTurnsOutputs, importHistoryIfEmpty } from "../../conversation/history-import.js";
import { readSent } from "../../conversation/sent-log.js";
import { codexAppServerFromArgs, codexTrusts, readCodexTrustedProjects, readCodexWorkspaceWriteNetworkAccess } from "../../conversation/codex-launch.js";
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";

/** X4: codex の設定の置き場。CODEX_HOME（無ければ ~/.codex）。 */
const codexHomeOf = (env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(env.HOME || process.env.HOME || "", ".codex");

/** X4: codex の信頼の記録は config.toml の projects。持ち主は確かめない（呼ぶ側が checkOwner: false にする）。 */
export function codexLaunchTrust(env: NodeJS.ProcessEnv): { trusts(dir: string): boolean; label: string } | undefined {
  const trusted = readCodexTrustedProjects(codexHomeOf(env));
  return trusted ? { trusts: (d: string) => codexTrusts(trusted, d), label: "codex" } : undefined;
}

/**
 * X4: codex の会話は共通の管理（agent-conversation）+ codex の対話の plugin（startInteractive）で動かす。
 * thread/start に渡す物は RunRequest（modelValue = TUI の `-m`、permissionPolicy.mode、providerOptions.codex.extraArgs = TUI の `-c`）。
 * 再開の時の前の会話の取り込みは providerOptions.codex.onResumed（plugin が thread/resume の答えを渡し、保留の知らせはその後に流す）。
 */
export function createCodexConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  // TUI の `--add-dir`（書ける dir を足す）を app-server の sandbox の書ける root に写す
  const roots = i.addDirs();
  const { extraArgs, model } = codexAppServerFromArgs(i.launch?.args ?? []);
  const codexPath = c?.codexPath ?? (i.launch ? i.launch.command : "codex");
  const attachmentsDir = i.sessionDir ? join(i.sessionDir, "attachments") : undefined;
  const sentLog = i.sessionDir ? join(i.sessionDir, "sent-messages.jsonl") : undefined;
  const now = Date.now;
  const log = i.log;
  // E1b: resume で hub に前の会話が無ければ、thread/resume の答えの turns から取り込む
  const onResumed = async (thread: unknown, threadId: string): Promise<void> => {
    try {
      const matcher = attachmentsDir ? await createAttachmentMatcher(attachmentsDir) : undefined;
      importHistoryIfEmpty(i.hub, i.session, codexTurnsOutputs((thread as { turns?: unknown } | undefined)?.turns, threadId, now, matcher, readSent(sentLog)));
    } catch (e) {
      log(`codex の前の会話の取り込みに失敗: ${i.session} ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const conv = createAgentConversation({
    session: i.session,
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    askBroker: i.askBroker,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    agent: (approval) => ({
      probe: async () => ({ available: true }),
      start: (req, signal) => startInteractive({ approval, codexPath, ...(c?.codexPrefixArgs ? { prefixArgs: c.codexPrefixArgs } : {}), ...(c?.codexDriverFactory ? { driverFactory: c.codexDriverFactory } : {}), log }, req, signal),
    }),
    request: {
      cwd: i.cwd,
      profileRef: "",
      modelValue: model ?? null,
      env: i.env as Record<string, string>,
      permissionPolicy: { mode: i.permissionMode },
      ...(i.resumeSessionId ? { resumeRef: i.resumeSessionId } : {}),
      providerOptions: {
        codex: {
          ...(roots.length ? { writableRoots: roots } : {}),
          // R35 L7 permission mode を変えた turn/start の networkAccess は利用者の codex の設定に合わせる（無ければ codex の既定）
          ...(readCodexWorkspaceWriteNetworkAccess(codexHomeOf(i.env)) === true ? { workspaceWriteNetworkAccess: true } : {}),
          ...(extraArgs.length ? { extraArgs } : {}),
          onResumed,
        },
      },
    },
    ...(sentLog ? { sentLog } : {}),
    ...(i.firstMessage ? { firstMessage: i.firstMessage, onFirstMessage: i.onFirstMessage } : {}),
    onStateChange: i.onStateChange,
    onRestart: i.onRestart,
    onSessionId: i.onSessionId,
    log,
  });
  // capabilities は今の道と同じく無し（null）。ConversationSupervisor の型が claude の物の為、forward して null にする
  return {
    start: () => conv.start(),
    send: (text, from, attachments) => conv.send(text, from, attachments),
    interrupt: () => conv.interrupt(),
    setModel: (m) => conv.setModel(m),
    setPermissionMode: (m) => conv.setPermissionMode(m),
    stop: () => conv.stop(),
    capabilities: null,
    get state() { return conv.state; },
    get sessionId() { return conv.sessionId; },
    get pid() { return conv.pid; },
    get restarts() { return conv.restarts; },
    get inputLocked() { return conv.inputLocked; },
  };
}
