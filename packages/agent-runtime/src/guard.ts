import { AgentRuntimeError } from "./errors.ts";
import type { AgentHandle, AgentInstance, RunInput, RunRequest } from "./contract.ts";
import type { RunEnd, RuntimeEvent } from "./events.ts";
import type { AgentManifest } from "./manifest.ts";

/**
 * plugin の handle の包み。次の 3 つは plugin に任せず、ここで守る:
 *  - 終端（run_end）は必ず 1 回。2 回目以降と、終端の後の event は捨てる。終端無しで閉じたら作って出す。
 *  - event の順序は plugin の出した順のまま（並べ替え・重複の取り込みをしない）。
 *  - close は何度呼んでもよい（plugin の close は 1 回だけ呼ぶ）。
 */
export function guardHandle(inner: AgentHandle, signal: AbortSignal, mode: RunRequest["mode"] = "interactive"): AgentHandle {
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
    queue.push(end);
    notify();
    void closeInner();
  };

  const onAbort = () => finish({ kind: "run_end", outcome: "cancelled", reason: "aborted" });
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  void (async () => {
    try {
      for await (const ev of inner.events) {
        if (ended) break;
        if (ev.kind === "run_end") {
          finish({ kind: "run_end", outcome: ev.outcome, ...(ev.reason !== undefined ? { reason: ev.reason } : {}) });
          break;
        }
        queue.push(ev);
        notify();
      }
      finish({ kind: "run_end", outcome: "error", reason: "stream ended without terminal event" });
    } catch (e) {
      finish({ kind: "run_end", outcome: "error", reason: e instanceof Error ? e.message : String(e) });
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
    async close() {
      finish({ kind: "run_end", outcome: "cancelled", reason: "closed" });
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
      if (!manifest.catalog.models.some((m) => m.value === request.modelValue)) throw new AgentRuntimeError("invalid_request", `unknown model: ${request.modelValue}`, manifest.id);
      if (request.resumeRef && !caps.resume) throw new AgentRuntimeError("invalid_request", `${manifest.id} cannot resume`, manifest.id);
      return guardHandle(inst.start(request, signal), signal, request.mode);
    },
  };
}
