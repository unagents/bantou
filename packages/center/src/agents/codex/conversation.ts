/**
 * codex の会話の道の supervisor の組み立て（記述表 createConversation）と、起動前の関門で使う codex の信頼の記録の読み（記述表 launchTrust）。
 * sessions.ts に在った codexThreadOf・codexConversation と組み立てを移した物で、動きは同じ。
 */
import { join } from "node:path";
import { createCodexConversationSupervisor, type CodexConversationSupervisorOptions } from "../../conversation/codex-conversation-supervisor.js";
import { codexAppServerFromArgs, codexPermissionOf, codexTrusts, readCodexTrustedProjects, readCodexWorkspaceWriteNetworkAccess } from "../../conversation/codex-launch.js";
import type { ConversationSupervisor } from "../../conversation/conversation-supervisor.js";
import type { ConversationCreateInput } from "../descriptor.js";

/** X4: codex の設定の置き場。CODEX_HOME（無ければ ~/.codex）。 */
const codexHomeOf = (env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(env.HOME || process.env.HOME || "", ".codex");

/** X4: codex の信頼の記録は config.toml の projects。持ち主は確かめない（呼ぶ側が checkOwner: false にする）。 */
export function codexLaunchTrust(env: NodeJS.ProcessEnv): { trusts(dir: string): boolean; label: string } | undefined {
  const trusted = readCodexTrustedProjects(codexHomeOf(env));
  return trusted ? { trusts: (d: string) => codexTrusts(trusted, d), label: "codex" } : undefined;
}

/** X4: codex の thread/start に渡す物（TUI の起動の引数から `-c` の設定と model、permission mode から approvalPolicy・sandbox）。 */
function codexThreadOf(args: readonly string[] | undefined, permissionMode: string): Pick<CodexConversationSupervisorOptions, "extraArgs" | "thread"> {
  const { extraArgs, model } = codexAppServerFromArgs(args ?? []);
  return { ...(extraArgs.length ? { extraArgs } : {}), thread: { ...(model ? { model } : {}), ...codexPermissionOf(permissionMode) } };
}

/**
 * X4: codex の会話の supervisor を claude の supervisor の口（ConversationSupervisor）に合わせる。
 * capabilities は無い（null）。inputLocked は最初の turn が始まるまで（firstMessage が無ければ ready まで。止まった・落ちたら解く）。
 * onFirstMessage は最初の turn/start の結果で決める（成功 = 送った、失敗 = 送れなかった）。結果の前に止まった・落ちたら送れなかったとする。
 * busy は turn/start の結果より前に立つので、busy では決めない（R35 M3。失敗した時に引継ぎが「渡った」扱いで失われる）。
 */
function codexConversation(o: CodexConversationSupervisorOptions, onFirstMessage?: (sent: boolean) => void): ConversationSupervisor {
  let inputLocked = true;
  let firstDone = onFirstMessage === undefined;
  const inner = createCodexConversationSupervisor({
    ...o,
    onStateChange: (state, prev) => {
      if (state === "busy" || (state === "ready" && o.firstMessage === undefined) || state === "stopped" || state === "failed") inputLocked = false;
      if (!firstDone && (state === "stopped" || state === "failed")) {
        firstDone = true;
        onFirstMessage?.(false);
      }
      o.onStateChange?.(state, prev);
    },
    onTurnStart: (ok) => {
      if (!firstDone) {
        firstDone = true;
        onFirstMessage?.(ok);
      }
      o.onTurnStart?.(ok);
    },
  });
  return {
    start: () => inner.start(),
    send: (text, from, attachments) => Promise.resolve(inner.send(text, from, attachments)),
    interrupt: () => inner.interrupt(),
    setModel: (m) => inner.setModel(m),
    setPermissionMode: (m) => inner.setPermissionMode(m),
    stop: () => inner.stop(),
    get state() {
      return inner.state;
    },
    get sessionId() {
      return inner.sessionId;
    },
    capabilities: null,
    get pid() {
      return inner.pid;
    },
    get restarts() {
      return inner.restarts;
    },
    get inputLocked() {
      return inputLocked;
    },
  };
}

export function createCodexConversation(i: ConversationCreateInput): ConversationSupervisor {
  const c = i.overrides;
  // TUI の `--add-dir`（書ける dir を足す）を app-server の sandbox の書ける root に写す
  const roots = i.addDirs();
  return codexConversation(
    {
      session: i.session,
      askBroker: i.askBroker,
      ...(i.preflight ? { preflight: i.preflight } : {}),
      guard: i.guard,
      hub: i.hub,
      budget: i.budget,
      codexPath: c?.codexPath ?? (i.launch ? i.launch.command : "codex"),
      cwd: i.cwd,
      env: i.env,
      ...(i.sessionDir ? { attachmentsDir: join(i.sessionDir, "attachments"), sentLog: join(i.sessionDir, "sent-messages.jsonl") } : {}),
      ...(c?.codexPrefixArgs ? { prefixArgs: c.codexPrefixArgs } : {}),
      ...(c?.codexDriverFactory ? { driverFactory: c.codexDriverFactory } : {}),
      ...codexThreadOf(i.launch?.args, i.permissionMode),
      ...(roots.length ? { writableRoots: roots } : {}),
      // R35 L7 permission mode を変えた turn/start の networkAccess は利用者の codex の設定に合わせる（無ければ codex の既定）
      ...(readCodexWorkspaceWriteNetworkAccess(codexHomeOf(i.env)) === true ? { workspaceWriteNetworkAccess: true } : {}),
      ...(i.resumeSessionId ? { resumeSessionId: i.resumeSessionId } : {}),
      ...(i.firstMessage ? { firstMessage: i.firstMessage } : {}),
      onStateChange: i.onStateChange,
      onRestart: i.onRestart,
      onSessionId: i.onSessionId,
      log: i.log,
    },
    i.firstMessage ? i.onFirstMessage : undefined,
  );
}
