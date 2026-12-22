import { assertJaiLaunchInput } from "./launch-input.js";
/** worker の 1 run: 実行子を起こす → query → 終端ちょうど 1 回 → 実行子を止める。許可の問いは自動で許可せず断る。 */
import { AgentRuntimeError, type AgentHandle, type RunErrorCode, type RunRequest } from "../../runtime/index.ts";
import type { RunEnd, RuntimeEvent } from "../../runtime/events.ts";
import { codeOfNotice, denyAll, EventQueue, makeSession, toRuntime, type JaiRunDeps } from "./common.js";
import { DEFAULT_JAI_TURN_START_TIMEOUT_MS } from "./session.js";

/** outputSchema を追加の指示に足す文（1 か所）。SDK に構造化の結果の option が在るかは非公開で確かめられないので、文で頼む。 */
export const jaiSchemaInstruction = (schema: Record<string, unknown>): string =>
  `最後の返答は、次の JSON schema に合う JSON だけにしてください（前後に説明や code fence を付けない）。\n${JSON.stringify(schema)}`;

export function startWorkerRun(deps: JaiRunDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  assertJaiLaunchInput(request, deps.catalog ?? null);
  const q = new EventQueue();
  const startedAt = Date.now();
  let ended = false;
  let lastText = "";
  let failure: { code: RunErrorCode; message: string } | null = null;
  let timer: NodeJS.Timeout | undefined;
  const instructions = [request.instructions, request.outputSchema ? jaiSchemaInstruction(request.outputSchema) : undefined].filter(Boolean).join("\n\n") || undefined;

  let liveChild: number | null = null;
  const exitChild = () => {
    if (liveChild === null) return;
    const pid = liveChild;
    liveChild = null;
    try { request.hooks?.onExit?.(pid); } catch { /* host の例外は run を止めない */ }
  };
  const finish = (result: RunEnd["result"]) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    exitChild();
    q.push({ kind: "run_end", result: { durationMs: Date.now() - startedAt, ...(session.sessionId ? { providerSessionId: session.sessionId } : {}), ...result } });
    q.end();
    void session.stop();
  };
  const err = (code: RunErrorCode, message: string, extra: Partial<RunEnd["result"]> = {}) => finish({ outcome: "error", error: { code, message }, ...extra });

  const onTurnEnd = (ev: Extract<RuntimeEvent, { kind: "turn_end" }>) => {
    if (ev.result === "interrupted") return finish({ outcome: "cancelled", reason: "interrupted" });
    if (ev.result === "error" && (ev.reason === "process_exited" || ev.reason === "protocol_error")) return err("crashed", `JAI の実行子が止まった (${ev.reason})`);
    if (ev.result === "error") return err(failure?.code ?? "provider_error", failure?.message ?? "run failed");
    if (request.outputSchema) {
      let value: unknown;
      try { value = JSON.parse(lastText.trim()); } catch { return err("output_invalid", "the last message is not JSON", { finalText: lastText }); }
      return finish({ outcome: "ok", finalText: lastText, structuredOutput: value });
    }
    finish({ outcome: "ok", finalText: lastText });
  };

  const session = makeSession(deps, request, {
    instructions,
    maxRestarts: 0,
    emit: (outs) => {
      for (const o of outs) {
        const e = toRuntime(o);
        if (!e || ended || e.kind === "user_message" || e.kind === "status") continue;
        if (e.kind === "assistant_block" && e.block === "text" && !e.parentToolUseId) lastText = e.text;
        if (e.kind === "notice") { const c = codeOfNotice(e.code); if (c) failure = { code: c, message: e.text }; }
        q.push(e);
        if (e.kind === "turn_end") onTurnEnd(e);
      }
    },
    decide: denyAll,
    // 子が発言を受けた合図（run.started）を返さない: session は待ちを解いて ready に戻すだけで turn_end を出さないので、run はここで終える
    // （timeoutMs が無くても終わる）。session が同じ時に流す notice（turn_start_timeout）を先に通してから終える
    onTurnStart: (ok, why) => {
      if (!ok && why === "timeout") queueMicrotask(() => err("timed_out", `JAI did not start the run (no run.started within ${deps.turnStartTimeoutMs ?? DEFAULT_JAI_TURN_START_TIMEOUT_MS}ms)`, { timedOut: true }));
    },
    onProcess: (pid) => { if (!ended) { liveChild = pid; request.hooks?.onSpawn?.({ pid, pgid: pid }); } },
    onChildExit: () => exitChild(),
    onFail: (_code, text, runCode) => err(runCode, text),
  });

  const onAbort = () => finish({ outcome: "cancelled", reason: "aborted" });
  if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  if (request.timeoutMs) timer = setTimeout(() => err("timed_out", `timed out after ${request.timeoutMs}ms`, { timedOut: true }), request.timeoutMs);

  // 呼び出しの直後の abort に勝てるよう、実行子は 1 tick 待ってから起こす（起こした後に止められた子は plugin が止める）
  void Promise.resolve().then(() => (ended ? { ok: false as const, reason: "state" as const, message: undefined } : session.start())).then((r) => {
    if (ended) { void session.stop(); return; }
    if (!r.ok) return err(r.code ?? "crashed", r.message ?? "start failed");
    if (!session.send(request.input.text, { text: request.input.text, from: { kind: "user" } })) err("crashed", "could not send the input");
  });

  return {
    capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: true },
    events: q.events,
    async send() { throw new AgentRuntimeError("unsupported_operation", "worker run takes input only at start"); },
    async interrupt() { await session.interrupt(); },
    async setModel() { throw new AgentRuntimeError("unsupported_operation", "setModel is not supported in a worker run"); },
    async setPermissionMode() { throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported in a worker run"); },
    async close() { finish({ outcome: "cancelled", reason: "closed" }); await session.stop(); },
  };
}
