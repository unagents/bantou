/** 対話: 1 回の query に続けて発言を送る。resume は保存済みの sessionId（project は足さない = 元の認証のまま）。 */
import { AgentRuntimeError, type AgentHandle, type RunErrorCode, type RunRequest } from "@agent-hand/bantou-agent-runtime";
import type { RunEnd } from "@agent-hand/bantou-agent-runtime/events";
import { classifyStartFailure, EventQueue, makeSession, toRuntime, type JaiRunDeps } from "./common.js";

/** center の permissionMode のうち、道具の許可を問わずに許す物。 */
export const JAI_AUTO_ALLOW_MODES: ReadonlySet<string> = new Set(["auto", "bypassPermissions"]);
const CLIENT = { kind: "user" } as const;

export function startInteractive(deps: JaiRunDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  const q = new EventQueue();
  const startedAt = Date.now();
  const autoAllow = JAI_AUTO_ALLOW_MODES.has(request.permissionPolicy.mode);
  let ended = false;
  const finish = (end: RunEnd) => {
    if (ended) return;
    ended = true;
    q.push(end);
    q.end();
  };
  const fail = (code: RunErrorCode, message: string) =>
    finish({ kind: "run_end", result: { outcome: "error", durationMs: Date.now() - startedAt, error: { code, message } } });
  const session = makeSession(deps, request, {
    instructions: request.instructions,
    emit: (outs) => { for (const o of outs) { const e = toRuntime(o); if (e) q.push(e); } },
    decide: async (ask, sig) => {
      if (autoAllow) return { decision: "allow" };
      const r = await deps.agent.approval({ askId: ask.askId, toolName: ask.toolName, input: ask.input, mode: "interactive", signal: sig });
      return r.decision === "allow" ? { decision: "allow" } : { decision: "deny", reason: r.reason };
    },
    onProcess: (pid) => { if (!ended) request.hooks?.onSpawn?.({ pid, pgid: pid }); },
    onFail: (code, text) => fail(code === "process_exited" || code === "protocol_error" || code === "restart_failed" ? "crashed" : classifyStartFailure(text).code, text),
  });
  const ready = Promise.resolve().then(() => (ended ? { ok: false as const, reason: "state" as const, message: "closed" } : session.start())).then((r) => {
    if (ended) return false;
    if (!r.ok) {
      const c = classifyStartFailure(r.message ?? "start failed");
      fail(c.code, c.message);
      return false;
    }
    return session.send(request.input.text, { text: request.input.text, from: CLIENT, ...(request.input.attachments ? { attachments: request.input.attachments } : {}) });
  });
  const onAbort = () => { void session.stop().finally(() => finish({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt, reason: "aborted" } })); };
  if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });

  return {
    events: q.events,
    async send(input) {
      if (!(await ready) || !session.send(input.text, { text: input.text, from: CLIENT, ...(input.attachments ? { attachments: input.attachments } : {}) })) {
        throw new AgentRuntimeError("run_closed", "jai session is not accepting input");
      }
    },
    async interrupt() { await session.interrupt(); },
    async setModel(modelValue) {
      if (!(await session.setModel(modelValue ?? undefined))) throw new AgentRuntimeError("plugin_error", "jai rejected the model change");
    },
    async close() {
      signal.removeEventListener("abort", onAbort);
      await session.stop();
      finish({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt, reason: "closed", ...(session.sessionId ? { providerSessionId: session.sessionId } : {}) } });
    },
  };
}
