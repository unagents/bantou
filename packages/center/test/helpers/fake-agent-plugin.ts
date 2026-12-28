/** 契約の上で動く偽の plugin（3 者の busy の定め方の違いをまねる）。test 専用。 */
import { AgentRuntimeError, KUROCO_STOP_UNCONFIRMED, type AgentHandle, type AgentInstance, type ApprovalDecision, type HandleCapabilities, type RunInput, type RunRequest, type RuntimeEvent, type SendReceipt, type ToolApproval } from "@agent-hand/bantou-agent-bridge/runtime";

/** output = 出力が来て busy（claude）、turn = turn の始まりで busy（codex）、run = run の始まりで busy（jai） */
export type BusyStyle = "output" | "turn" | "run";

export type FakeOptions = {
  style?: BusyStyle;
  caps?: Partial<HandleCapabilities>;
  /** 起こし直しが 2 回目も落ちる（run_end error で終わる） */
  failAfterRestart?: boolean;
  /** start で ready にならず error で終わる */
  failStart?: boolean;
  /** start を ready にしない（status を出さない） */
  holdReady?: boolean;
  /** send が accepted:false を返す */
  rejectSend?: boolean;
  /** send が例外を投げる */
  throwSend?: boolean;
  /** close の時の終端を、止めた後に実行の終了を確認できなかった形（error・reason が KUROCO_STOP_UNCONFIRMED）にする */
  closeUnconfirmed?: boolean;
  /** close の時の終端を、失敗（error）にする。decided が真なら「止められる前に決めた」印（decidedBeforeStop）を付ける */
  closeWithError?: { decided: boolean };
  /** close が返らない */
  closeHang?: boolean;
  /** send の返りの ref */
  ref?: Record<string, string>;
  /** started: late = 少し後に ok:true、false = 少し後に ok:false、hang = 決着しない、無い = 付けない */
  started?: "late" | "false" | "hang";
  /** send の返事を、返す側が release するまで返さない（遅れて来る返事） */
  holdSend?: boolean;
  /** start が同期で例外を投げる */
  throwStart?: boolean;
  /** onSpawn を呼ばない（pid が分からない） */
  noSpawn?: boolean;
  /** provider_session の後に onSpawn（attach の順の test 用） */
  spawnAfterSession?: boolean;
};

export function fakePlugin(opts: FakeOptions = {}) {
  const style = opts.style ?? "output";
  const caps: HandleCapabilities = { interrupt: true, setModel: "next_turn", setPermissionMode: "next_turn", steer: false, images: true, contextUsage: false, resume: true, ...opts.caps };
  let releaseSend: () => void = () => undefined;
  const sendGate = new Promise<void>((r) => { releaseSend = r; });
  const log = { sends: [] as RunInput[], models: [] as Array<string | null>, modes: [] as string[], interrupts: 0, requests: [] as RunRequest[], decisions: [] as ApprovalDecision[], closes: 0, signals: [] as AbortSignal[], approval: null as ToolApproval | null };
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let nextPid = 1000;
  let askSeq = 0;
  let hooks: RunRequest["hooks"];
  const emit = (e: RuntimeEvent) => { if (ended) return; q.push(e); if (e.kind === "run_end") ended = true; wake?.(); wake = null; };
  const turn = (text: string) => {
    if (style === "output") { emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: `echo:${text}` }); emit({ kind: "status", state: "running" }); }
    else { emit({ kind: "status", state: "running" }); emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: `echo:${text}` }); }
    emit({ kind: "turn_end", result: "success" });
    emit({ kind: "status", state: "idle" });
  };
  const handle = (): AgentHandle => ({
    capabilities: caps,
    events: (async function* () {
      while (true) {
        const e = q.shift();
        if (e) { yield e; if (e.kind === "run_end") return; continue; }
        if (ended) return;
        await new Promise<void>((r) => (wake = r));
      }
    })(),
    async send(input): Promise<SendReceipt> {
      log.sends.push(input);
      if (opts.throwSend) throw new Error("send boom");
      if (opts.rejectSend) return { accepted: false, code: "crashed", reason: "rejected" };
      const t = input.text;
      const startedP = opts.started === "late" ? new Promise<{ ok: true }>((r) => setTimeout(() => r({ ok: true }), 30))
        : opts.started === "false" ? new Promise<{ ok: false; code: "crashed"; reason: string }>((r) => setTimeout(() => r({ ok: false, code: "crashed", reason: "not started" }), 30))
        : opts.started === "hang" ? new Promise<{ ok: true }>(() => undefined) : undefined;
      const receipt: SendReceipt = { accepted: true, queued: false, ...(opts.ref ? { ref: opts.ref } : {}), ...(startedP ? { started: startedP } : {}) };
      if (opts.holdSend) await sendGate;
      if (t === "crash") {
        emit({ kind: "status", state: "running" });
        emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "partial" });
        emit({ kind: "divider", reason: "restart", attempt: 1 });
        emit({ kind: "status", state: "starting" });
        hooks?.onExit?.();
        hooks?.onSpawn?.({ pid: ++nextPid, pgid: nextPid });
        if (opts.failAfterRestart) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "again" } } }); return receipt; }
        emit({ kind: "status", state: "idle" });
        return receipt;
      }
      if (t === "/clear") { emit({ kind: "provider_session", id: "s-clear", prev: "s1" }); return receipt; }
      if (t.startsWith("ask")) {
        void log.approval!({ askId: `k${++askSeq}`, toolName: t === "ask-q" ? "AskUserQuestion" : "Bash", input: { command: "ls" }, mode: "interactive", signal: new AbortController().signal, ...(t === "ask-q" ? { kind: "question" as const } : { suggestions: [{ rule: "Bash" }] }) }).then((d) => { log.decisions.push(d); }, () => undefined);
        return receipt;
      }
      turn(t);
      return receipt;
    },
    async interrupt() { log.interrupts++; emit({ kind: "turn_end", result: "interrupted" }); emit({ kind: "status", state: "idle" }); },
    async setModel(m) { if (!caps.setModel) throw new AgentRuntimeError("unsupported_operation", "setModel"); log.models.push(m); },
    async setPermissionMode(m) { if (!caps.setPermissionMode) throw new AgentRuntimeError("unsupported_operation", "setPermissionMode"); log.modes.push(m); },
    async close() { log.closes++; if (opts.closeHang) return new Promise<void>(() => undefined); if (opts.closeUnconfirmed) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "timed_out", message: "stop unconfirmed" }, reason: KUROCO_STOP_UNCONFIRMED } }); return; } if (opts.closeWithError) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "boom-decided" } }, ...(opts.closeWithError.decided ? { decidedBeforeStop: true as const } : {}) }); return; } emit({ kind: "run_end", result: { outcome: "cancelled", reason: "closed" } }); },
  });
  /** run_end を出さずに events を終える（plugin の stream が落ちた形） */
  const endStream = () => { ended = true; wake?.(); wake = null; };
  const agent = (approval: ToolApproval): AgentInstance => {
    log.approval = approval;
    return {
      probe: async () => ({ available: true }),
      start(req, signal) {
        if (opts.throwStart) throw new Error("spawn boom");
        log.requests.push(req);
        log.signals.push(signal);
        hooks = req.hooks;
        const h = handle();
        queueMicrotask(() => {
          if (!opts.noSpawn && !opts.spawnAfterSession) hooks?.onSpawn?.({ pid: nextPid, pgid: nextPid });
          emit({ kind: "provider_session", id: req.resumeRef ?? "s1", prev: null });
          if (!opts.noSpawn && opts.spawnAfterSession) setTimeout(() => hooks?.onSpawn?.({ pid: nextPid, pgid: nextPid }), 30);
          if (opts.failStart) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "executable_missing", message: "no cli" } } }); return; }
          if (opts.holdReady) return;
          emit({ kind: "status", state: "idle" });
        });
        return h;
      },
    };
  };
  return { agent, log, emit, endStream, releaseSend: () => releaseSend() };
}
