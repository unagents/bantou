/**
 * codex の対話の 1 run（契約の `start(request, signal)`、mode: "interactive"）。session.ts の部品を包んで契約の AgentHandle にする。新しい動きは足さない。
 *   request の mode・env・model・resumeRef・instructions・mcpServers → run.ts（worker）と同じ対応で app-server の起動・thread に載せる。
 *   送信（send）: idle なら turn/start、turn 中なら turn/steer（今の対話と同じ）。request.input.text が最初の発言。順序は呼んだ順。
 *   許可の問い → `deps.approval`（mode: "interactive"）へ。app-server が問いを取り消す・run が終わる時は signal が abort される。
 *     答え: allow / deny は decision（allow の remember、deny の reason）。利用者への質問は decision に添えた `answers`（問い → label）。
 *   落ちた時: 1 回だけ thread/resume で起こし直す（divider restart）。2 回目は run_end（error, crashed）。
 *   close・signal の abort: 子を止めて run_end（cancelled）をちょうど 1 回。
 * 発言の user_message の event は、ここ（center の代わり）が作る。添付（RunInput.attachments）は path を持たない為、まだ送らない。
 */
import { AgentRuntimeError, type AgentHandle, type RunErrorCode, type RunRequest, type RuntimeEvent, type ToolApproval } from "../../runtime/index.ts";
import { workerConfigArgs } from "./run.js";
import { CODEX_DEFAULT_PERMISSION, codexPermissionOf } from "./launch.js";
import { isAuthError, type AskReply } from "./normalize.js";
import { createCodexSession, type CodexSessionOptions, type CodexStartResult } from "./session.js";

export type CodexInteractiveDeps = {
  /** 許可の問いの行き先（host の approval） */
  approval: ToolApproval;
  codexPath: string;
  prefixArgs?: string[];
  rpcTimeoutMs?: number;
  initializeTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: CodexSessionOptions["driverFactory"];
  log?: (msg: string) => void;
};

/** approval の答え（契約の ApprovalDecision に、codex の返事に要る物を添えられる）。 */
type DecisionExt = { decision: "allow" | "deny"; reason?: string; remember?: boolean; answers?: Record<string, string | readonly string[]>; updatedInput?: Record<string, unknown> };

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** approval の答え → codex の返事の元（center の controlToAskReply と同じ対応）。 */
export function decisionToAskReply(d: DecisionExt): AskReply {
  if (d.decision === "deny") return { decision: "deny", ...(d.reason ? { message: d.reason } : {}) };
  if (isRec(d.answers)) return { decision: "answer", answers: d.answers };
  return { decision: "allow", ...(d.remember ? { remember: true } : {}), ...(d.updatedInput ? { updatedInput: d.updatedInput } : {}) };
}

/** 起動の失敗 → 契約の error の code */
function startFailureCode(r: Extract<CodexStartResult, { ok: false }>, resuming: boolean): RunErrorCode {
  if (r.reason === "spawn") return "executable_missing";
  const data = isRec(r.rpcError?.data) ? r.rpcError.data : undefined;
  if (isAuthError(data?.codexErrorInfo) || isAuthError(r.rpcError?.data)) return "auth_missing";
  if (r.phase === "thread" && r.rpcKind === "error" && resuming) return "session_missing";
  return "provider_error";
}

export function startInteractive(deps: CodexInteractiveDeps, req: RunRequest, signal: AbortSignal): AgentHandle {
  const log = deps.log ?? (() => {});
  const queue: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (e: RuntimeEvent) => {
    queue.push(e);
    wake?.();
    wake = null;
  };
  const startedAt = Date.now();
  let ended = false;
  let closing: Promise<void> | null = null;
  let failCode: RunErrorCode | undefined;
  let failMessage: string | undefined;
  /** 問いの取り消し（process の終了・run の終了）。取り消すたびに作り直す（起こし直しの後の問いは生きる）。 */
  let askAbort = new AbortController();
  const cancelAsks = () => {
    const a = askAbort;
    askAbort = new AbortController();
    a.abort();
  };

  const cfg = workerConfigArgs(req);
  const perm = codexPermissionOf(req.permissionPolicy.mode);
  const session = createCodexSession(
    {
      codexPath: deps.codexPath,
      prefixArgs: deps.prefixArgs,
      cwd: req.cwd,
      env: { ...req.env, ...cfg.env } as NodeJS.ProcessEnv,
      extraArgs: cfg.args,
      thread: {
        approvalPolicy: perm.approvalPolicy ?? CODEX_DEFAULT_PERMISSION.approvalPolicy,
        sandbox: perm.sandbox,
        ...(req.modelValue ? { model: req.modelValue } : {}),
      },
      resumeThreadId: req.resumeRef,
      defaultTimeoutMs: deps.rpcTimeoutMs,
      initializeTimeoutMs: deps.initializeTimeoutMs,
      closeGraceMs: req.closeGraceMs,
      maxRestarts: deps.maxRestarts,
      driverFactory: deps.driverFactory,
    },
    {
      onState: () => {
        const w = stateWaiters;
        stateWaiters = [];
        for (const r of w) r();
      },
      onOutputs: (outs) => {
        if (ended) return;
        for (const o of outs) if (o.type === "event") push(o.event as RuntimeEvent);
      },
      onSpawn: (pid) => {
        try {
          req.hooks?.onSpawn?.({ pid, pgid: pid });
        } catch {
          /* host の hook の例外は run を壊さない */
        }
      },
      onRestart: () => {
        if (!ended) push({ kind: "divider", reason: "restart" });
      },
      onNotice: (level, code, text) => {
        if (code === "process_exited" || code === "restart_failed") {
          failCode = "crashed";
          failMessage = text;
        }
        if (!ended) push({ kind: "notice", level, code, text });
      },
      onClosed: (why) => {
        // 失敗（落ちた・起こし直しに失敗）は終端にする。stop は close / abort が終端を出す
        // （起動の失敗は start の結果が code を決めて終端にする）
        if (why === "failed" && failCode) void finish({ outcome: "error", error: { code: failCode ?? "crashed", message: failMessage ?? "codex の process が止まりました" } });
      },
      ask: async (r) => {
        const sig = AbortSignal.any([r.signal, askAbort.signal]);
        if (sig.aborted) return undefined;
        try {
          const decision = (await Promise.race([
            deps.approval({ askId: r.requestId, toolName: r.ask.toolName, input: r.ask.input, mode: req.mode, signal: sig }),
            new Promise<undefined>((res) => sig.addEventListener("abort", () => res(undefined), { once: true })),
          ])) as DecisionExt | undefined;
          return decision && !sig.aborted ? decisionToAskReply(decision) : undefined;
        } catch {
          return undefined; // 問いに答えられない = 取り消し
        }
      },
      onCancelAsks: cancelAsks,
      log,
    },
  );

  async function finish(result: { outcome: "error" | "cancelled"; error?: { code: RunErrorCode; message: string } }): Promise<void> {
    if (ended) return;
    ended = true;
    cancelAsks(); // 答え待ちの許可の問いを取り消す（終端・close・abort）
    await session.stop();
    for (const r of stateWaiters.splice(0)) r();
    try {
      req.hooks?.onExit?.();
    } catch {
      /* 無視 */
    }
    push({
      kind: "run_end",
      result: { ...result, ...(session.sessionId ? { providerSessionId: session.sessionId } : {}), durationMs: Date.now() - startedAt },
    });
  }

  // start の直後の abort を先に受ける（終端の後に app-server を起こさない・host に onSpawn を届けない）
  const ready: Promise<boolean> = Promise.resolve().then(() => (ended ? ({ ok: false, reason: "state" } as CodexStartResult) : session.start())).then(
    async (r) => {
      if (r.ok) return true;
      if (!ended && r.reason !== "state") await finish({ outcome: "error", error: { code: startFailureCode(r, !!req.resumeRef), message: r.message ?? "codex を起動できない" } });
      return false;
    },
    async (e) => {
      await finish({ outcome: "error", error: { code: "crashed", message: e instanceof Error ? e.message : String(e) } });
      return false;
    },
  );

  /** 起こし直しの間（starting）の発言は、終わるまで待つ。 */
  let stateWaiters: Array<() => void> = [];
  const settledState = async () => {
    while (!ended && session.state === "starting") await new Promise<void>((r) => stateWaiters.push(r));
  };
  /** 送信の順序。最初の発言は request.input。 */
  let chain: Promise<void> = Promise.resolve();
  const sendNow = async (text: string): Promise<void> => {
    if (!(await ready)) throw new AgentRuntimeError("run_closed", "the run is closed");
    await settledState();
    if (ended || !session.canSend()) throw new AgentRuntimeError("run_closed", "the run is closed");
    push({ kind: "user_message", text, from: { kind: "user" }, queued: session.state === "busy" });
    session.send([{ type: "text", text, text_elements: [] }]);
  };
  const enqueue = (text: string): Promise<void> => {
    const p = chain.then(() => sendNow(text));
    chain = p.catch(() => {});
    return p;
  };
  void enqueue(req.input.text).catch(() => {});

  const close = (): Promise<void> => (closing ??= finish({ outcome: "cancelled" }));
  if (signal.aborted) void close();
  else signal.addEventListener("abort", () => void close(), { once: true });

  return {
    capabilities: { interrupt: true, setModel: "now", setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
    events: (async function* () {
      while (true) {
        const e = queue.shift();
        if (e) {
          yield e;
          if (e.kind === "run_end") return;
          continue;
        }
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(input) {
      if (ended) throw new AgentRuntimeError("run_closed", "the run is closed");
      await enqueue(input.text);
      return { accepted: true, queued: false };
    },
    async setPermissionMode() {
      throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported");
    },
    async interrupt() {
      if (!ended) await session.interrupt();
    },
    async setModel(modelValue) {
      if (ended) throw new AgentRuntimeError("run_closed", "the run is closed");
      await session.setModel(modelValue ?? "");
    },
    close,
  };
}
