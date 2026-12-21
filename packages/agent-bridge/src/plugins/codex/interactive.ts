/**
 * codex の対話の 1 run（契約の `start(request, signal)`、mode: "interactive"）。session.ts の部品を包んで契約の AgentHandle にする。
 * Center の共通の管理（conversation/agent-conversation.ts）から使う（対応表は docs/design/agent-plugins.md）。
 *   start は発言を受けない（input は空）。起動の済みは最初の `status: idle`（その前に `provider_session`）。それまでの send は待たせる。
 *   send: idle なら turn/start、turn 中なら turn/steer（expectedTurnId）。追加の発言は前の返事を待たずに出す（終わった turn への追加の返事は、後の発言が 2 秒まで待つ）。中断・モデルの変更は、相手の返事を待つ発言を待たない（shared/send-order.ts）。その成否で SendReceipt（accepted / queued、ref.thread）。user_message は Center が作る。
 *   status: busy → running（発言が無いのに始まった turn は cause: "output"）、turn の終わり → idle、許可の問い中 → waiting_ask、起こし直し → starting。
 *   model・権限 mode は次の turn/start から効く。thread/resume の答えは providerOptions.codex.onResumed へ渡し、その後で保留の知らせを流す。
 *   許可の問い → `deps.approval`（kind・description 付き、askId = 相手の id を元にした一意な値）。取り消し（process の終了・run の終了）は signal の abort。
 *   落ちた時: 1 回だけ thread/resume で起こし直す（divider{restart, attempt}、途切れた turn に interrupted を 1 回、終わりの来ない tool_call・task を閉じる）。2 回目は run_end（error, crashed）。
 *   close・signal の abort: 子を止めて run_end（cancelled）をちょうど 1 回。止めた時は起こし直さない。
 */
import { AgentRuntimeError, ASK_RUN_ENDED, DEFAULT_SEND_TIMEOUT_MS, type AgentHandle, type HandleCapabilities, type RunErrorCode, type RunInput, type RunRequest, type RuntimeEvent, type SendReceipt, type SendStarted, type StatusBody, type ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";
import { conversationStopStages } from "@agent-hand/bantou-agent-bridge/runtime/process";
import { createSendOrder } from "../shared/send-order.js";
import { createOpenItems } from "./open-items.js";
import { workerConfigArgs } from "./run.js";
import { CODEX_DEFAULT_PERMISSION, codexPermissionOf } from "./launch.js";
import { isAuthError, type AskReply } from "./normalize.js";
import type { UserInput } from "./app-server-types.js";
import { createCodexSession, type CodexSendIssued, type CodexSessionOptions, type CodexStartResult } from "./session.js";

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

/** 発言を送らなかった理由（利用者に出る文） */
const SEND_STOPPED_TEXT = "codex が止まったので送りませんでした";
const SEND_INTERRUPTED_TEXT = "中断したので、待っていた発言は送りませんでした";
const SEND_LATE_TEXT = "codex が前の発言に答えないので送りませんでした";
const SEND_LATE_START_TEXT = "codex の起動が終わらないので送りませんでした";

/** approval の答え（契約の ApprovalDecision。allow に answers を添えた古い形も受ける）。 */
type DecisionExt = { decision: "allow" | "deny" | "answer"; reason?: string; remember?: boolean; answers?: Record<string, string | readonly string[]>; updatedInput?: Record<string, unknown> };

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** approval の答え → codex の返事の元（center の controlToAskReply と同じ対応）。 */
export function decisionToAskReply(d: DecisionExt): AskReply {
  if (d.decision === "deny") return { decision: "deny", ...(d.reason ? { message: d.reason } : {}) };
  if (isRec(d.answers)) return { decision: "answer", answers: d.answers }; // 答えは配列のまま codex へ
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

const CAPABILITIES: HandleCapabilities = { interrupt: true, setModel: "next_turn", setPermissionMode: "next_turn", steer: true, images: true, contextUsage: true, resume: true };

/** 添付 → UserInput。画像は localImage、ほかは path を文に足す（今の supervisor と同じ）。文が空（画像だけ）なら text は付けない。 */
function codexUserInput(input: RunInput): UserInput[] {
  const atts = input.attachments ?? [];
  const body = input.text + atts.filter((a) => !a.image).map((a) => ` ${a.path} `).join("");
  return [
    ...atts.filter((a) => a.image).map((a) => ({ type: "localImage" as const, path: a.path })),
    ...(body.trim() !== "" || atts.length === 0 ? [{ type: "text" as const, text: body, text_elements: [] }] : []),
  ];
}

export function startInteractive(deps: CodexInteractiveDeps, req: RunRequest, signal: AbortSignal): AgentHandle {
  if (req.input.text !== "" || (req.input.attachments?.length ?? 0) > 0) throw new AgentRuntimeError("invalid_request", "an interactive start takes no input; use send");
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
  let lastPid: number | undefined;
  /** 終わり始めた（終端はまだ）。この後は app-server を起こさない */
  let finishing = false;
  let finished: Promise<void> | null = null;
  let failCode: RunErrorCode | undefined;
  let failMessage: string | undefined;
  /** 問いの取り消し（process の終了・run の終了）。取り消すたびに作り直す（起こし直しの後の問いは生きる）。 */
  let askAbort = new AbortController();
  const cancelAsks = () => {
    const a = askAbort;
    askAbort = new AbortController();
    a.abort(ASK_RUN_ENDED);
  };

  // status: 同じ状態は続けて出さない。fresh = 待機から新しい turn が始まった（問いを待つ間の、利用者の発言による turn も）
  let lastStatus: StatusBody["state"] | null = null;
  const status = (state: StatusBody["state"], cause?: "output", fresh = false) => {
    if (ended || state === lastStatus) return;
    const back = !fresh && lastStatus === "waiting_ask" && state === "running"; // 問いの後に同じ turn へ戻っただけ。画面への記録は turn の始まりの 1 つ
    lastStatus = state;
    push({ kind: "status", state, ...(cause ? { cause } : {}), ...(back ? { stateOnly: true as const } : {}) });
  };
  let pendingAsks = 0;
  /** 終わりの来ていない turn・tool_call・task（落ちた時・終わる時に閉じる） */
  let turnOpen = false;
  const open = createOpenItems(push);
  const track = (e: RuntimeEvent) => {
    open.track(e);
    if (e.kind === "turn_end") turnOpen = false;
  };
  /** 起こし直しで途切れた turn を閉じる。run の終わりに途切れた turn の turn_end は host が足す（止めた為か、起こし直す為かは host が知っている） */
  const closeCut = () => {
    open.close();
    // 途切れた turn の終わりは最後に出す（後ろに tool_result が来ると、host が「まだ開いた turn」と見て中断の印を 2 つにする）
    if (turnOpen) {
      turnOpen = false;
      push({ kind: "turn_end", result: "interrupted", reason: "restart" });
    }
  };

  const cfg = workerConfigArgs(req);
  const perm = codexPermissionOf(req.permissionPolicy.mode);
  const opt = req.providerOptions?.codex;
  const extraArgs = opt?.extraArgs ?? [];
  // 同じ設定を host も渡す時（Center は TUI の起動の引数から写す）は、plugin の分を付けない
  const own = cfg.args.flatMap((a, i) => (i % 2 === 1 && !extraArgs.some((x) => x.startsWith(a.slice(0, a.indexOf("=") + 1))) ? ["-c", a] : []));
  const guarded = <A extends unknown[]>(f: ((...a: A) => void) | undefined) => (...a: A) => {
    try {
      f?.(...a);
    } catch {
      /* host の hook の例外は run を壊さない */
    }
  };
  const onRawLine = guarded(req.hooks?.onRawLine);
  const session = createCodexSession(
    {
      codexPath: deps.codexPath,
      prefixArgs: deps.prefixArgs,
      cwd: req.cwd,
      env: { ...req.env, ...cfg.env } as NodeJS.ProcessEnv,
      extraArgs: [...own, ...extraArgs],
      thread: {
        approvalPolicy: perm.approvalPolicy ?? CODEX_DEFAULT_PERMISSION.approvalPolicy,
        sandbox: perm.sandbox,
        ...(req.modelValue ? { model: req.modelValue } : {}),
      },
      writableRoots: opt?.writableRoots,
      workspaceWriteNetworkAccess: opt?.workspaceWriteNetworkAccess,
      resumeThreadId: req.resumeRef,
      defaultTimeoutMs: deps.rpcTimeoutMs,
      initializeTimeoutMs: deps.initializeTimeoutMs,
      ...conversationStopStages(req.closeGraceMs),
      maxRestarts: deps.maxRestarts,
      driverFactory: deps.driverFactory,
      onRawLine: req.hooks?.onRawLine ? (l) => onRawLine(l) : undefined,
    },
    {
      onState: (next, prev) => {
        wakeStates();
        if (next === "busy") {
          turnOpen = true;
          status("running", session.ownStart ? undefined : "output", true);
        } else if (next === "ready") status("idle");
        else if (next === "starting" && prev !== "starting") status("starting");
      },
      onTurn: () => wakeSends(),
      onThread: (id, prev) => {
        if (!ended) push({ kind: "provider_session", id, prev });
      },
      onOutputs: (outs) => {
        if (ended) return;
        for (const o of outs) {
          if (o.type !== "event") continue;
          const e = o.event as RuntimeEvent;
          // status は session の状態から出す（normalizer の turn/started の running と重ねない）
          if (e.kind === "status") {
            status(e.state);
            continue;
          }
          track(e);
          push(e);
        }
      },
      onSpawn: (pid) => {
        lastPid = pid;
        guarded(req.hooks?.onSpawn)({ pid, pgid: pid });
      },
      onResumed: opt?.onResumed ? (thread, threadId) => opt.onResumed!(thread, threadId) : undefined,
      onRestart: (info) => {
        if (ended) return;
        closeCut();
        push({ kind: "divider", reason: "restart", attempt: info.attempt });
      },
      onNotice: (level, code, text) => {
        // 失敗の理由が決まった（子を止める前）。終端を出し終えるまで、close は理由を替えない
        if (!finishing && (code === "process_exited" || code === "restart_failed" || code === "spawn_failed" || code === "initialize_failed")) failureDecided ??= deferred();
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
        if (finishing || sig.aborted) return undefined; // 終わり始めた後の問いは host に届けない
        pendingAsks++;
        status("waiting_ask");
        push({ kind: "ask_order", askId: r.requestId }); // 先に出した文・道具の行の後で、問いが見える
        try {
          const decision = (await Promise.race([
            deps.approval({
              askId: r.requestId,
              inOrder: true,
              toolName: r.ask.toolName,
              input: r.ask.input,
              mode: req.mode,
              signal: sig,
              kind: r.ask.type,
              ...(r.ask.description ? { description: r.ask.description } : {}),
              ...(r.ask.suggestions !== undefined ? { suggestions: [r.ask.suggestions] } : {}),
            }),
            new Promise<undefined>((res) => sig.addEventListener("abort", () => res(undefined), { once: true })),
          ])) as DecisionExt | undefined;
          return decision && !sig.aborted ? decisionToAskReply(decision) : undefined;
        } catch {
          return undefined; // 問いに答えられない = 取り消し
        } finally {
          // 待機中に問いが来るのは、子の thread（subagent）の問い。答えたら待機に戻す
          if (--pendingAsks === 0) { if (session.state === "busy") status("running"); else if (session.state === "ready") status("idle"); }
        }
      },
      onCancelAsks: cancelAsks,
      log,
    },
  );

  let failureDecided: { p: Promise<void>; go: () => void } | null = null;
  const deferred = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
  type EndResult = { outcome: "error" | "cancelled"; error?: { code: RunErrorCode; message: string } };
  /** 終わらせる。理由は最初の 1 回で決まり、2 度目以降（close が後から来る）も、終端を出し終えるまで待てる様に同じ Promise を返す。 */
  function finish(result: EndResult): Promise<void> {
    if (result.outcome === "error") failureDecided?.go();
    return (finished ??= finishNow(result));
  }
  async function finishNow(result: EndResult): Promise<void> {
    finishing = true;
    signal.removeEventListener("abort", onAbort);
    cancelAsks(); // 答え待ちの許可の問いを取り消す（終端・close・abort）
    await session.stop();
    wakeStates();
    wakeSends();
    for (const settle of [...startedWaiters]) settle({ ok: false, code: "crashed", reason: "the run ended before the turn started" });
    open.close();
    status(result.outcome === "error" ? "error" : "stopped");
    ended = true;
    try {
      req.hooks?.onExit?.(lastPid);
    } catch {
      /* 無視 */
    }
    push({
      kind: "run_end",
      result: { ...result, ...(session.sessionId ? { providerSessionId: session.sessionId } : {}), durationMs: Date.now() - startedAt },
      ...(result.outcome !== "cancelled" ? { decidedBeforeStop: true as const } : {}),
    });
  }

  // start の直後の abort を先に受ける（終端の後に app-server を起こさない・host に onSpawn を届けない）
  const ready: Promise<boolean> = Promise.resolve().then(() => (finishing ? ({ ok: false, reason: "state" } as CodexStartResult) : session.start())).then(
    async (r) => {
      if (r.ok) return true;
      if (!finishing && r.reason !== "state") await finish({ outcome: "error", error: { code: startFailureCode(r, !!req.resumeRef), message: r.message ?? "codex を起動できない" } });
      return false;
    },
    async (e) => {
      await finish({ outcome: "error", error: { code: "crashed", message: e instanceof Error ? e.message : String(e) } });
      return false;
    },
  );

  /** 起こし直しの間（starting）の発言は、終わるまで待つ（中断で取りやめたら、そこで待ち終える）。 */
  const stateWaiters: Array<() => void> = [];
  const wakeStates = () => { for (const r of stateWaiters.splice(0)) r(); };
  const settledState = async (no: number) => {
    while (!finishing && !off(no) && session.state === "starting") await new Promise<void>((r) => stateWaiters.push(r));
  };
  /** 発言と操作の順。相手を待つ間の印を流し、包みが画面の event を溜めない様にする */
  const order = createSendOrder((waiting) => push({ kind: "send_wait", waiting }));
  /** 準備（thread/start の答え）が済んだ。済んだ後の発言は、相手を待つ扱いにしない（同じ時に頼まれた中断に追い越されない） */
  let prepared = false;
  void ready.then((ok) => { prepared = ok; });
  /** 成否の決まっていない発言 */
  const unanswered = new Set<CodexSendIssued>();
  /** 返事を待っている発言を、待たずに出させる（中断が、先に頼まれた発言を追い越さない様に） */
  let hurrying = false;
  const sendWaiters: (() => void)[] = [];
  const wakeSends = () => { for (const f of sendWaiters.splice(0)) f(); };
  const blocked = (no: number) => !finishing && !hurrying && !off(no) && [...unanswered].some((i) => session.mustWait(i));
  const unblocked = async (no: number) => { while (blocked(no)) await new Promise<void>((r) => sendWaiters.push(r)); };
  /** 頼まれた発言の数と、出す前に中断で取りやめた所（この番号までの、まだ出していない発言は出さない） */
  let asked = 0;
  let dropped = 0;
  /**
   * 頼まれてから待つ上限。過ぎたら断りとして返し、後から出さない（「失敗」と見て利用者が送り直した時に、2 重に届かない様に）。
   * 包みの上限は「結末が分からない」失敗を返すので、その前に plugin が決める。
   */
  const sendLimitMs = (req.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS) * 0.9;
  const late = new Set<number>();
  /** 出さない事に決まった発言か */
  const off = (no: number) => no <= dropped || late.has(no);
  const stopped = () => new AgentRuntimeError("run_closed", SEND_STOPPED_TEXT);
  /** まだ出していない発言（この番号まで）と、断られて送り直しを待つ発言を、中断で取りやめる。中断の後に、新しい turn で走らせない */
  const dropWaiting = (upto: number) => {
    dropped = upto;
    session.dropResends();
    wakeStates();
  };
  const sendNow = async (input: RunInput, no: number): Promise<SendReceipt> => {
    if (!prepared && !(await order.peer(ready, true))) throw stopped(); // 最初の準備の間は画面に出す物が無いので、印を流さない
    for (;;) {
      const restarting = session.state === "starting";
      if (finishing || (!restarting && !session.canSend())) throw stopped();
      if (late.delete(no)) return { accepted: false, code: "timed_out", reason: SEND_LATE_TEXT }; // 断りはもう返してある
      if (no <= dropped) return { accepted: false, code: "provider_error", reason: SEND_INTERRUPTED_TEXT, interrupted: true };
      if (restarting) await order.peer(settledState(no));
      // turn の id が分かるまでは、追加の発言の相手が決まらない。終わった turn への追加が断られて送り直す間も、追い越さない様に待つ（上限つき）
      else if (blocked(no)) await order.peer(unblocked(no)); // 待つ間に落ちたら、上へ戻って起こし直しを待つ
      else break;
    }
    const issued = session.sendTurn(codexUserInput(input));
    if (!issued) return { accepted: false, code: "crashed", reason: "codex に送れる状態ではありません" };
    unanswered.add(issued);
    const answered = () => { unanswered.delete(issued); wakeSends(); };
    void issued.outcome.then(answered, answered);
    // turn/start（turn 中は turn/steer）を出した所ですぐ返す。成否は started。止めた・落ちた時は必ず ok:false で決着する
    const started = new Promise<SendStarted>((resolve) => {
      const settle = (v: SendStarted) => {
        startedWaiters.delete(settle);
        resolve(v);
      };
      startedWaiters.add(settle);
      void issued.outcome.then(
        (r) => settle(r.ok ? { ok: true } : { ok: false, code: "provider_error", reason: r.message }),
        (e) => settle({ ok: false, code: "provider_error", reason: e instanceof Error ? e.message : String(e) }),
      );
    });
    return { accepted: true, queued: issued.queued, ref: { thread: issued.threadId }, started };
  };
  /** 先に頼まれて返事を待っている発言を、今の turn への追加として出し切らせる（止める turn が在る時だけ。後で新しい turn で走らせない） */
  const hurry = () => {
    if (finishing || session.state !== "busy" || session.turnId === null) return false;
    hurrying = true;
    wakeSends();
    return true;
  };
  /** upto = この中断より前に頼まれた発言の番号 */
  const interruptNow = async (upto: number): Promise<void> => {
    hurrying = false;
    if (ended || finishing) throw new AgentRuntimeError("run_closed", "the run is closed");
    if (session.state === "ready" && ![...unanswered].some((i) => i.turn === null)) {
      // 止める turn は無い。終わった turn への追加の返事を待つ発言が残っていれば、出さない・送り直さない事にする
      dropWaiting(upto);
      throw new AgentRuntimeError("not_running", "no turn to interrupt");
    }
    if (prepared && session.state === "starting" && (order.sending || unanswered.size > 0)) {
      // 起こし直しの間。止める turn は無く、起こし直しを待つ発言だけが在る
      dropWaiting(upto);
      throw new AgentRuntimeError("not_running", "no turn to interrupt");
    }
    const r = await session.interrupt();
    if (r.ok) return;
    if (r.kind !== "not_sent") throw new AgentRuntimeError("plugin_error", r.message ?? "interrupt failed");
    // 発言を送った後で turn の id がまだ決まっていない（送る途中・turn/start の答え待ち）時は、止める指示が届かない。待機中の not_running と分ける
    if (order.sending || unanswered.size > 0 || session.state === "busy") throw new AgentRuntimeError("turn_starting", "turn is starting; interrupt not delivered");
    const none = new AgentRuntimeError("not_running", "no turn to interrupt");
    if (session.state === "starting") none.undelivered = true; // 起動・起こし直しの途中
    throw none;
  };
  /** 決着していない started（終わる時に ok:false で決着させる） */
  const startedWaiters = new Set<(v: SendStarted) => void>();

  /** 失敗の理由が決まっていて終端がまだなら、その終端（error）を待ってから閉じる（最初の理由が残る）。 */
  const close = async (): Promise<void> => {
    if (failureDecided && !finishing) await failureDecided.p;
    return finish({ outcome: "cancelled" });
  };
  function onAbort() { void close(); }
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  return {
    capabilities: CAPABILITIES,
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
    send(input) {
      if (finishing) return Promise.reject(stopped());
      const no = ++asked;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<SendReceipt>((resolve) => {
        timer = setTimeout(() => {
          late.add(no);
          resolve({ accepted: false, code: "timed_out", reason: session.state === "starting" ? SEND_LATE_START_TEXT : SEND_LATE_TEXT });
          wakeStates();
          wakeSends();
        }, sendLimitMs);
      });
      return Promise.race([order.send(() => sendNow(input, no)), limit]).finally(() => clearTimeout(timer));
    },
    interrupt() {
      const upto = asked;
      return order.op(() => interruptNow(upto), { hurry });
    },
    setModel: (modelValue) => order.op(async () => {
      if (ended) throw new AgentRuntimeError("run_closed", "the run is closed");
      await session.setModel(modelValue ?? "");
    }),
    setPermissionMode: (mode) => order.op(async () => {
      if (ended) throw new AgentRuntimeError("run_closed", "the run is closed");
      const r = await session.setPermissionMode(mode);
      if (!r.ok) throw new AgentRuntimeError("invalid_request", r.message ?? `unsupported permission mode: ${mode}`);
    }),
    close,
  };
}
