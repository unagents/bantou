/** 契約の上で動く偽の plugin（3 者の busy の定め方の違いをまねる）。test 専用。 */
import { AgentRuntimeError, type AgentHandle, type AgentInstance, type ApprovalDecision, type HandleCapabilities, type RunInput, type RunRequest, type RuntimeEvent, type ToolApproval } from "@agent-hand/bantou-agent-runtime";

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
};

export function fakePlugin(opts: FakeOptions = {}) {
  const style = opts.style ?? "output";
  const caps: HandleCapabilities = { interrupt: true, setModel: "next_turn", setPermissionMode: "next_turn", steer: false, images: true, contextUsage: false, resume: true, ...opts.caps };
  const log = { sends: [] as RunInput[], models: [] as Array<string | null>, modes: [] as string[], interrupts: 0, requests: [] as RunRequest[], decisions: [] as ApprovalDecision[], closes: 0, approval: null as ToolApproval | null };
  const q: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let nextPid = 1000;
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
    async send(input) {
      log.sends.push(input);
      const t = input.text;
      if (t === "crash") {
        emit({ kind: "status", state: "running" });
        emit({ kind: "assistant_block", messageId: "m", index: 0, block: "text", text: "partial" });
        emit({ kind: "divider", reason: "restart", attempt: 1 });
        emit({ kind: "status", state: "starting" });
        hooks?.onSpawn?.({ pid: ++nextPid, pgid: nextPid });
        if (opts.failAfterRestart) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "crashed", message: "again" } } }); return; }
        emit({ kind: "status", state: "idle" });
        return;
      }
      if (t === "/clear") { emit({ kind: "provider_session", id: "s-clear", prev: "s1" }); return; }
      if (t.startsWith("ask")) {
        const d = await log.approval!({ askId: "k1", toolName: t === "ask-q" ? "AskUserQuestion" : "Bash", input: { command: "ls" }, mode: "interactive", signal: new AbortController().signal, ...(t === "ask-q" ? { kind: "question" as const } : { suggestions: [{ rule: "Bash" }] }) });
        log.decisions.push(d);
        return;
      }
      turn(t);
    },
    async interrupt() { log.interrupts++; emit({ kind: "turn_end", result: "interrupted" }); emit({ kind: "status", state: "idle" }); },
    async setModel(m) { if (!caps.setModel) throw new AgentRuntimeError("unsupported_operation", "setModel"); log.models.push(m); },
    async setPermissionMode(m) { if (!caps.setPermissionMode) throw new AgentRuntimeError("unsupported_operation", "setPermissionMode"); log.modes.push(m); },
    async close() { log.closes++; emit({ kind: "run_end", result: { outcome: "cancelled", reason: "closed" } }); },
  });
  const agent = (approval: ToolApproval): AgentInstance => {
    log.approval = approval;
    return {
      probe: async () => ({ available: true }),
      start(req) {
        log.requests.push(req);
        hooks = req.hooks;
        const h = handle();
        queueMicrotask(() => {
          hooks?.onSpawn?.({ pid: nextPid, pgid: nextPid });
          emit({ kind: "provider_session", id: req.resumeRef ?? "s1", prev: null });
          if (opts.failStart) { emit({ kind: "run_end", result: { outcome: "error", error: { code: "executable_missing", message: "no cli" } } }); return; }
          if (opts.holdReady) return;
          emit({ kind: "status", state: "idle" });
          if (req.input.text) turn(req.input.text);
        });
        return h;
      },
    };
  };
  return { agent, log, emit };
}
