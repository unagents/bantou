import { AgentRuntimeError, type RunErrorCode } from "./errors.ts";
import type { AgentHandle, AgentInstance, RunHooks, RunInput, RunMode } from "./contract.ts";
import type { RunEnd, RuntimeEvent } from "./events.ts";
import type { AgentManifest } from "./manifest.ts";
import { validateAgainstSchema } from "./schema.ts";

export type GuardOptions = {
  mode?: RunMode;
  outputSchema?: Record<string, unknown>;
  /** 包みが plugin に渡した hooks の状態。finish が onExit を終端より前に同期で呼ぶのに使う */
  process?: ProcessState;
};
export type ProcessState = { spawned: boolean; exited: boolean; fireExit(): void };

/**
 * host の hooks を包む。onExit は onSpawn の後に限り、ちょうど 1 回、同期で呼ぶ（終端の event より前は guardHandle が守る）。
 * host の hook の例外は run を壊さない。
 */
export function wrapHooks(hooks: RunHooks | undefined): { hooks: RunHooks; state: ProcessState } {
  const state: ProcessState = {
    spawned: false,
    exited: false,
    fireExit() {
      if (!state.spawned || state.exited) return;
      state.exited = true;
      try { hooks?.onExit?.(); } catch { /* host の hook の例外は無視 */ }
    },
  };
  return {
    state,
    hooks: {
      onSpawn(p) { if (state.spawned) return; state.spawned = true; try { hooks?.onSpawn?.(p); } catch { /* 無視 */ } },
      onExit: () => state.fireExit(),
      onRawLine(line) { try { hooks?.onRawLine?.(line); } catch { /* 無視 */ } },
    },
  };
}

const codeOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const errEnd = (code: RunErrorCode, message: string, startedAt: number): RunEnd => ({ kind: "run_end", result: { outcome: "error", durationMs: Date.now() - startedAt, error: { code, message } } });

/** 終端の result を整える: structuredOutput は schema で検証済みの時だけ残す。durationMs が無ければ補う。 */
function normalizeEnd(ev: RunEnd, opts: GuardOptions, startedAt: number): RunEnd {
  const r = { ...ev.result };
  if (r.durationMs === undefined) r.durationMs = Date.now() - startedAt;
  if (r.structuredOutput !== undefined) {
    const problem = opts.outputSchema ? validateAgainstSchema(r.structuredOutput, opts.outputSchema) : "no outputSchema requested";
    if (problem) {
      delete r.structuredOutput;
      if (opts.outputSchema && r.outcome === "ok") { r.outcome = "error"; r.error = { code: "output_invalid", message: problem }; }
    }
  }
  if (r.outcome === "error" && !r.error) r.error = { code: "provider_error", message: "error without detail" };
  if (r.outcome !== "error") delete r.error;
  return { kind: "run_end", result: r };
}

/**
 * plugin の handle の包み。次の事は plugin に任せず、ここで守る:
 *  - 終端（run_end）は必ず 1 回。2 回目以降と、終端の後の event は捨てる。終端無しで終わった・例外を投げた時は error の終端を作る。
 *  - onExit（process があった時）は終端より前に、同期で、ちょうど 1 回。
 *  - event の順序は plugin の出した順のまま（並べ替え・重複の取り込みをしない。読む側が遅くても欠けない）。
 *  - close は何度呼んでもよい（plugin の close は 1 回だけ呼ぶ）。
 */
export function guardHandle(inner: AgentHandle, signal: AbortSignal, opts: GuardOptions = {}): AgentHandle {
  const mode = opts.mode ?? "interactive";
  const startedAt = Date.now();
  const queue: RuntimeEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let closePromise: Promise<void> | null = null;

  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const closeInner = (): Promise<void> => (closePromise ??= Promise.resolve().then(() => inner.close()).catch(() => undefined));
  const finish = (end: RunEnd) => {
    if (ended) return;
    ended = true;
    opts.process?.fireExit();
    queue.push(end);
    notify();
    void closeInner();
  };
  const cancelled = (): RunEnd => ({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt } });

  const onAbort = () => finish(cancelled());
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  void (async () => {
    try {
      for await (const ev of inner.events) {
        if (ended) break;
        if (ev.kind === "run_end") {
          finish(normalizeEnd(ev, opts, startedAt));
          break;
        }
        queue.push(ev);
        notify();
      }
      finish(errEnd("crashed", "stream ended without terminal event", startedAt));
    } catch (e) {
      finish(errEnd("crashed", codeOf(e), startedAt));
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  })();

  let consumed = false;
  const events: AsyncIterable<RuntimeEvent> = {
    [Symbol.asyncIterator]() {
      if (consumed) throw new AgentRuntimeError("run_closed", "events can be iterated once");
      consumed = true;
      let done = false;
      return {
        async next() {
          while (true) {
            if (done) return { value: undefined, done: true };
            const ev = queue.shift();
            if (ev) {
              if (ev.kind === "run_end") done = true;
              return { value: ev, done: false };
            }
            await new Promise<void>((r) => (wake = r));
          }
        },
        async return() {
          done = true;
          return { value: undefined, done: true };
        },
      };
    },
  };

  return {
    events,
    async send(input: RunInput) {
      if (ended) throw new AgentRuntimeError("run_closed", "run already ended");
      if (mode === "worker") throw new AgentRuntimeError("unsupported_mode", "worker run takes input only at start");
      await inner.send(input);
    },
    async interrupt() {
      if (ended) return;
      await inner.interrupt();
    },
    async setModel(modelValue: string | null) {
      if (ended) throw new AgentRuntimeError("run_closed", "run already ended");
      if (typeof inner.setModel !== "function") throw new AgentRuntimeError("unsupported_operation", "setModel is not supported");
      await inner.setModel(modelValue);
    },
    async close() {
      finish(cancelled());
      await closeInner();
    },
  };
}

export function guardInstance(manifest: AgentManifest, inst: AgentInstance): AgentInstance {
  return {
    probe: (host) => inst.probe(host),
    start(request, signal) {
      const caps = manifest.capabilities;
      if (request.mode === "interactive" && !caps.interactive) throw new AgentRuntimeError("unsupported_mode", `${manifest.id} is not interactive`, manifest.id);
      if (request.mode === "worker" && !caps.worker) throw new AgentRuntimeError("unsupported_mode", `${manifest.id} has no worker mode`, manifest.id);
      if (request.resumeRef && !caps.resume) throw new AgentRuntimeError("invalid_request", `${manifest.id} cannot resume`, manifest.id);
      const { hooks, state } = wrapHooks(request.hooks);
      return guardHandle(inst.start({ ...request, hooks }, signal), signal, { mode: request.mode, outputSchema: request.outputSchema, process: state });
    },
  };
}
