/**
 * codex の会話の supervisor（計画の単位 X3）。claude の conversation-supervisor.ts と同じ口で、codex app-server（X1 の driver）を束ねる。
 *   起動: guard.claim → (preflight) → driver の起動 → initialize → thread/start（resume なら thread/resume）→ ready → 最初の発言。
 *   発言: idle（ready）なら turn/start、turn 中（busy）なら turn/steer（expectedTurnId = 今の turn）。user_message は center が hub に入れる。
 *   状態: turn/start で busy、turn/completed で ready。center の send の無い turn/started も busy にする。
 *   通知: codex-normalize（X2）→ hub.push。sessionId = codex の thread id。
 *   許可の request: codexRequestToAsk → askBroker（onCanUseTool の待ち）→ askReplyToCodex で答える。ask にしない物は fallbackReply。
 *   落ちた時: 予期しない終了は thread/resume（覚えた thread id）で 1 回だけ起こし直す（divider restart）。2 回目は failed と notice。
 *   permission mode → codex の approvalPolicy・sandbox（次の turn/start に載せる。`PERMISSION_MODE_TO_CODEX`）。
 *   会話の本文は log に出さない。
 */
import { PERMISSION_MODE_TO_CODEX, createCodexSession, sandboxPolicyOf } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { ASK_ANSWER_LISTS, type AskBroker, type AskReply } from "./ask-broker.js";
import { withPathText, type UserAttachment } from "./attachment-input.js";
import type { CodexAppServerDriver, CodexAppServerDriverOptions } from "./codex-app-server-driver.js";
import type { ThreadStartParams, UserInput } from "./codex-app-server-types.js";
import type { ControlResult } from "./control-channel.js";
import { appendSent, readSent } from "./sent-log.js";
import { basename } from "node:path";
import { codexTurnsOutputs, createAttachmentMatcher, importHistoryIfEmpty } from "./history-import.js";
import type { ConversationHub } from "./conversation-hub.js";
import type { BufferBudget } from "./buffer-budget.js";
import type { NormalizedOutput } from "./normalize.js";
import type { ProcessGuard, GuardClaim } from "./process-guard.js";
import type { ClientRef, ConversationEventBody } from "./types.js";
import type { SupervisorState, SupervisorStartResult } from "./conversation-supervisor.js";

export type { SupervisorState, SupervisorStartResult };

/** claude の permission mode → codex の approvalPolicy・sandbox。実体は agent-bridge/src/plugins/codex/launch.ts。 */
export { PERMISSION_MODE_TO_CODEX };

/** turn/start の sandboxPolicy。実体は agent-bridge/src/plugins/codex/session.ts。 */
export { sandboxPolicyOf };

export interface CodexConversationSupervisorOptions {
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  codexPath: string;
  cwd: string;
  /** 保存済みの添付の dir（<workspace>/<session>/attachments）。前の会話の画像を添付の id に突き合わせる */
  attachmentsDir?: string;
  /** 送った発言の記録の file（sent-log.ts）。無ければ記録しない */
  sentLog?: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  extraArgs?: string[];
  /** thread/start（resume）に足す物（model・approvalPolicy・sandbox 等） */
  thread?: Omit<ThreadStartParams, "cwd">;
  /** 書ける root に足す dir（session の参照フォルダ＝TUI の `--add-dir`）。sandbox が workspace-write の時だけ thread/start・turn/start に載せる */
  writableRoots?: readonly string[];
  /**
   * workspace-write の sandboxPolicy の networkAccess（利用者の codex の設定 `sandbox_workspace_write.network_access`。
   * 無ければ codex の既定の false）。permission mode を変えた時の turn/start で利用者の設定を上書きしないため。
   */
  workspaceWriteNetworkAccess?: boolean;
  /** 続きにする codex の thread id（起動時） */
  resumeSessionId?: string;
  firstMessage?: { text: string; from?: ClientRef };
  askBroker?: AskBroker;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onStateChange?: (state: SupervisorState, prev: SupervisorState) => void;
  /** turn/start の結果（ok = codex が turn を受けた）。発言が渡ったかの確定に使う（R35 M3。busy は結果より前に立つ） */
  onTurnStart?: (ok: boolean) => void;
  onSessionId?: (id: string, prev: string | null) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  initializeTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: CodexAppServerDriverOptions) => CodexAppServerDriver;
  clientInfo?: { name: string; version: string };
  now?: () => number;
  log?: (msg: string) => void;
}

export interface CodexConversationSupervisor {
  start(): Promise<SupervisorStartResult>;
  send(text: string, from?: ClientRef, attachments?: readonly UserAttachment[]): boolean;
  interrupt(): Promise<ControlResult>;
  setModel(model: string): Promise<ControlResult>;
  setPermissionMode(mode: string): Promise<ControlResult>;
  stop(): Promise<void>;
  readonly state: SupervisorState;
  readonly sessionId: string | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  /** 今の turn の id（turn 中だけ） */
  readonly turnId: string | null;
}

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** onCanUseTool の答え → AskReply（undefined = 取り消し）。 */
function controlToAskReply(r: { ok: boolean; response?: unknown }): AskReply | undefined {
  if (!r.ok || !isRec(r.response)) return undefined;
  const resp = r.response;
  if (resp.behavior === "deny") return { decision: "deny", ...(typeof resp.message === "string" ? { message: resp.message } : {}) };
  if (resp.behavior !== "allow") return undefined;
  const ui = isRec(resp.updatedInput) ? resp.updatedInput : {};
  const lists = (resp as { [ASK_ANSWER_LISTS]?: unknown })[ASK_ANSWER_LISTS];
  if (isRec(lists)) {
    const answers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(lists)) answers[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    return { decision: "answer", answers };
  }
  if (isRec(ui.answers)) {
    const answers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(ui.answers)) answers[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    return { decision: "answer", answers };
  }
  return { decision: "allow", remember: resp.updatedPermissions !== undefined };
}

export function createCodexConversationSupervisor(o: CodexConversationSupervisorOptions): CodexConversationSupervisor {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  let state: SupervisorState = "starting";
  let started = false;
  let claim: GuardClaim | null = null;
  const gateAbort = new AbortController();

  const setState = (next: SupervisorState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    o.onStateChange?.(next, prev);
  };

  const pushEvent = (body: ConversationEventBody) => {
    o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: session.sessionId ?? "" } } as NormalizedOutput);
  };

  const session = createCodexSession(
    {
      codexPath: o.codexPath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      extraArgs: o.extraArgs,
      thread: o.thread,
      writableRoots: o.writableRoots,
      workspaceWriteNetworkAccess: o.workspaceWriteNetworkAccess,
      resumeThreadId: o.resumeSessionId,
      initializeTimeoutMs: o.initializeTimeoutMs,
      maxRestarts: o.maxRestarts,
      driverFactory: o.driverFactory,
      clientInfo: o.clientInfo,
      now,
    },
    {
      onOutputs: (outs) => o.hub.push(o.session, outs as NormalizedOutput[]),
      onState: (next) => setState(next),
      onSpawn: (pid, threadId) => claim!.attach(pid, threadId),
      onThread: (id, prev, pid) => {
        claim?.attach(pid ?? 0, id);
        o.onSessionId?.(id, prev);
      },
      // E1b: resume で hub に前の会話が無ければ、thread/resume の答えの turns から取り込む
      onResumed: async (thread, threadId) => {
        try {
          const matcher = o.attachmentsDir ? await createAttachmentMatcher(o.attachmentsDir) : undefined;
          importHistoryIfEmpty(o.hub, o.session, codexTurnsOutputs((thread as { turns?: unknown } | undefined)?.turns, threadId, now, matcher, readSent(o.sentLog)));
        } catch (e) {
          log(`codex の前の会話の取り込みに失敗: ${o.session} ${e instanceof Error ? e.message : String(e)}`);
        }
      },
      onTurnStart: (ok) => o.onTurnStart?.(ok),
      onRestart: (info) => {
        pushEvent({ kind: "divider", reason: "restart" });
        o.budget.setState(o.session, "running");
        o.onRestart?.(info);
      },
      onNotice: (level, code, text) => pushEvent({ kind: "notice", level, code, text }),
      onClosed: () => {
        claim?.release();
        claim = null;
        o.budget.setState(o.session, "stopped");
      },
      onCancelAsks: () => o.askBroker?.cancelAll(),
      ask: o.askBroker
        ? async (req) => {
            const r = await o.askBroker!.onCanUseTool({
              requestId: req.requestId,
              subtype: "can_use_tool",
              request: {
                subtype: "can_use_tool",
                tool_name: req.ask.toolName,
                input: req.ask.input,
                ...(req.ask.description ? { description: req.ask.description } : {}),
                ...(req.ask.suggestions !== undefined ? { permission_suggestions: [req.ask.suggestions] } : {}),
              },
              signal: req.signal,
            });
            return controlToAskReply(r);
          }
        : undefined,
      log,
    },
  );
  o.askBroker?.bindSessionId(() => session.sessionId ?? "");

  /** B14: 画像は UserInput の localImage（codex 0.177.4 の型に在る）、それ以外は path を文に足す。 */
  const input = (text: string, attachments: readonly UserAttachment[] = []): UserInput[] => {
    const body = withPathText(text, attachments.filter((a) => !a.image).map((a) => a.path));
    return [
      ...attachments.filter((a) => a.image).map((a) => ({ type: "localImage" as const, path: a.path })),
      // 文が空（画像だけの発言）なら text は付けない
      ...(body.trim() !== "" || attachments.length === 0 ? [{ type: "text" as const, text: body, text_elements: [] }] : []),
    ];
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    if (!session.canSend()) return false;
    appendSent(o.sentLog, { at: Date.now(), text, files: attachments.filter((a) => a.image).map((a) => basename(a.path)), from, thread: session.sessionId! });
    // event には AttachmentRef だけを入れる（base64 は入れない。codex の userMessage の echo は normalize が捨てる）
    pushEvent({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: state === "busy" });
    return session.send(input(text, attachments));
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const c = o.guard.claim(o.session);
      if (!c.ok) {
        setState("stopped");
        return { ok: false, reason: c.reason };
      }
      claim = c;
      o.budget.setState(o.session, "running");
      if (o.preflight) {
        const g = await o.preflight(gateAbort.signal);
        if (session.stopping) return { ok: false, reason: "state" };
        if (!g.ok) {
          claim?.release();
          claim = null;
          o.budget.setState(o.session, "stopped");
          setState("stopped");
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      const r = await session.start();
      if (!r.ok) return r;
      if (o.firstMessage) sendUser(o.firstMessage.text, o.firstMessage.from ?? CENTER);
      return { ok: true };
    },
    send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    interrupt: () => session.interrupt(),
    setModel: (m) => session.setModel(m),
    setPermissionMode: (mode) => session.setPermissionMode(mode),
    async stop() {
      if (session.stopping) return;
      gateAbort.abort();
      await session.stop();
    },
    get state() {
      return state;
    },
    get sessionId() {
      return session.sessionId;
    },
    get pid() {
      return session.pid;
    },
    get restarts() {
      return session.restarts;
    },
    get turnId() {
      return session.turnId;
    },
  };
}
