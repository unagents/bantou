/**
 * codex の会話の道の supervisor の組み立て（記述表 createConversation）と、起動前の関門で使う codex の信頼の記録の読み（記述表 launchTrust）。
 * sessions.ts に在った codexThreadOf・codexConversation と組み立てを移した物で、動きは同じ。
 */
import { KUROCO_CLOSE_GRACE_MS, KUROCO_CLOSE_TIMEOUT_MS, kurocoAgent, withSessionAttachments } from "../kuroco-conversation.js";
import { join } from "node:path";
import { createRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { createCodexPlugin, startInteractive } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createAgentConversation } from "../../conversation/agent-conversation.js";
import { createAttachmentMatcher, codexTurnsOutputs, hubIsEmpty, importHistoryIfEmpty } from "../../conversation/history-import.js";
import { readSent } from "../../conversation/sent-log.js";
import { codexAppServerOf, codexTrusts, readCodexTrustedProjects, readCodexWorkspaceWriteNetworkAccess } from "../../conversation/codex-launch.js";
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import { hostDeps } from "../claude/conversation.js";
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
  // 起動の組み立てが解決した型付きの option に在ればそれを使う（Issue #126）。無い時（起動の組み立てを通らない道）は呼び手の値
  const opt = i.launch?.options?.kind === "codex" ? i.launch.options : undefined;
  const roots = opt?.addDirs ? [...opt.addDirs] : i.addDirs();
  const permissionMode = opt?.permissionMode ?? i.permissionMode;
  // 起動の組み立てが解決した型付きの option を変換するだけ（argv は読み直さない。Issue #126）
  const { extraArgs, model } = codexAppServerOf(opt);
  // networkAccess は起動の組み立てが config.toml から 1 回読んだ値を使う（Issue #126）。起動の組み立てを通らない道だけ、今までどおりここで読む
  const networkAccess = opt ? opt.workspaceWriteNetworkAccess : readCodexWorkspaceWriteNetworkAccess(codexHomeOf(i.env));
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
  // 契約の包み（registry）を通す。終端 1 回・閉じる上限・event の順は包みが守る（Claude・一時チャットと同じ）
  const reg = createRegistry([{
    manifest: createCodexPlugin().manifest,
    // Kuroco の Model で動かす時も、契約の包み（registry）と request の組み立ては同じ物を通す（Issue #135）
    // Kuroco の道は前の会話の取り込み（onResumed）を持たない。再開で Hub が空の時だけ起動を断る（Hub に履歴が在る時と新規は続ける）
    create: (deps) => c?.kuroco ? kurocoAgent({ ...withSessionAttachments(c.kuroco, i.sessionDir), refuse: () => c.kuroco?.refuse?.() ?? (i.resumeSessionId && hubIsEmpty(i.hub, i.session) ? "codex の再開で、前の会話の取り込みは未対応（Hub に履歴が無い）" : undefined) })(deps.approval) : ({
      probe: async () => ({ available: true }),
      start: (req, signal) => startInteractive({ approval: deps.approval, codexPath, ...(c?.codexPrefixArgs ? { prefixArgs: c.codexPrefixArgs } : {}), ...(c?.codexDriverFactory ? { driverFactory: c.codexDriverFactory } : {}), log }, req, signal),
    }),
  }]);
  const conv = createAgentConversation({
    session: i.session,
    guard: i.guard,
    hub: i.hub,
    budget: i.budget,
    askBroker: i.askBroker,
    ...(i.preflight ? { preflight: i.preflight } : {}),
    agent: (approval) => reg.create("codex", { ...hostDeps(log), approval }),
    // Kuroco の時だけ、包みの猶予と stop の待ちを adapter の猶予より長くする（猶予超過の run_end を読むため。他の plugin の既定は変えない）
    ...(c?.kuroco ? { closeTimeoutMs: KUROCO_CLOSE_TIMEOUT_MS } : {}),
    request: {
      ...(c?.kuroco ? { closeGraceMs: KUROCO_CLOSE_GRACE_MS } : {}),
      cwd: i.cwd,
      profileRef: "",
      modelValue: model ?? null,
      env: i.env as Record<string, string>,
      permissionPolicy: { mode: permissionMode },
      ...(i.resumeSessionId ? { resumeRef: i.resumeSessionId } : {}),
      providerOptions: {
        codex: {
          ...(roots.length ? { writableRoots: roots } : {}),
          // R35 L7 permission mode を変えた turn/start の networkAccess は利用者の codex の設定に合わせる（無ければ codex の既定）
          ...(networkAccess === true ? { workspaceWriteNetworkAccess: true } : {}),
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
  return conv;
}
