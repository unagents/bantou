/**
 * 対話: 1 回の query に続けて発言を送る。resume は保存済みの sessionId（project は足さない = 元の認証のまま）。
 * start は発言を受けない（input は空）。起動が済んだ事は最初の `status: idle` で知らせ、それまでの send は待たせる。
 * 発言の受け取り: 待機中の send は run.started（accepted）まで待つ（30 秒来なければ accepted:false、状態は ready に戻る）。run 中の send は列に積む（queued）。
 */
import { AgentRuntimeError, type AgentHandle, type HandleCapabilities, type RunErrorCode, type RunInput, type RunRequest, type SendReceipt } from "@agent-hand/bantou-agent-runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-runtime/events";
import { classifyStartFailure, EventQueue, makeSession, toRuntime, withPathText, type JaiRunDeps } from "./common.js";
import { JAI_AUTO_ALLOW_MODES } from "./permission.js";

const CLIENT = { kind: "user" } as const;
type StatusState = Extract<RuntimeEvent, { kind: "status" }>["state"];

export const JAI_INTERACTIVE_CAPABILITIES: HandleCapabilities = { interrupt: true, setModel: "next_turn", setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: true };

export function startInteractive(deps: JaiRunDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  if (request.input.text !== "" || (request.input.attachments?.length ?? 0) > 0) throw new AgentRuntimeError("invalid_request", "interactive start takes no input; use send");
  const q = new EventQueue();
  const startedAt = Date.now();
  const autoAllow = JAI_AUTO_ALLOW_MODES.has(request.permissionPolicy.mode);
  let ended = false;
  let spawned = false;
  let lastPid = -1;
  let lastStatus: StatusState | null = null;
  let openAsks = 0;
  let announcedId: string | null = null;
  let receiptWait: ((r: SendReceipt) => void) | null = null;

  const status = (s: StatusState) => {
    if (ended || s === lastStatus) return;
    lastStatus = s;
    q.push({ kind: "status", state: s });
  };
  const announceId = (id: string, prev: string | null) => {
    if (ended || id === announcedId) return;
    announcedId = id;
    q.push({ kind: "provider_session", id, prev });
  };
  const finish = (end: RunEnd) => {
    if (ended) return;
    ended = true;
    if (spawned) { try { request.hooks?.onExit?.(); } catch { /* host の例外は run を止めない */ } }
    receiptWait?.({ accepted: false, code: "crashed", reason: "run ended" });
    receiptWait = null;
    q.push(end);
    q.end();
  };
  const fail = (code: RunErrorCode, message: string) => {
    status("error");
    finish({ kind: "run_end", result: { outcome: "error", durationMs: Date.now() - startedAt, error: { code, message } } });
  };
  const session = makeSession(deps, request, {
    instructions: request.instructions,
    emit: (outs) => {
      for (const o of outs) {
        const e = toRuntime(o);
        if (!e || ended) continue;
        // status は 1 か所（ここ）で出す。run.started の running は、問いの待ちの間は waiting_ask を優先する
        if (e.kind === "status") { status(openAsks > 0 ? "waiting_ask" : e.state); continue; }
        q.push(e);
      }
    },
    decide: async (ask, sig) => {
      if (autoAllow) return { decision: "allow" };
      openAsks++;
      status("waiting_ask");
      try {
        const r = await deps.agent.approval({ askId: ask.askId, toolName: ask.toolName, input: ask.input, mode: "interactive", signal: sig });
        if (r.decision === "allow") return { decision: "allow", ...(r.updatedInput ? { updatedInput: r.updatedInput } : {}) };
        return { decision: "deny", ...(r.decision === "deny" && r.reason ? { reason: r.reason } : {}) };
      } finally {
        openAsks--;
        if (openAsks === 0 && session.state === "busy") status("running");
      }
    },
    onSessionId: announceId,
    onAsksCancelled: () => { openAsks = 0; },
    onProcess: (pid) => {
      if (ended || pid === lastPid) return;
      lastPid = pid;
      spawned = true;
      request.hooks?.onSpawn?.({ pid, pgid: pid });
    },
    onStateChange: (next) => {
      if (next === "ready") status("idle");
      else if (next === "starting") status("starting");
    },
    onTurnStart: (ok, why) => {
      const r = receiptWait;
      receiptWait = null;
      r?.(ok ? { accepted: true, queued: false } : { accepted: false, code: why === "timeout" ? "timed_out" : "crashed", reason: why === "timeout" ? "jai did not acknowledge the input in time" : "jai stopped before taking the input" });
    },
    onFail: (code, text) => fail(code === "process_exited" || code === "protocol_error" || code === "restart_failed" ? "crashed" : classifyStartFailure(text).code, text),
  });
  const ready = Promise.resolve().then(() => (ended ? { ok: false as const, reason: "state" as const, message: "closed" } : session.start())).then((r) => {
    if (ended) return false;
    if (!r.ok) {
      const c = classifyStartFailure(r.message ?? "start failed");
      fail(c.code, c.message);
      return false;
    }
    if (session.sessionId) announceId(session.sessionId, null);
    return true;
  });
  const onAbort = () => { void session.stop().finally(() => finish({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt, reason: "aborted" } })); };
  if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });

  const unsupported = (what: string) => new AgentRuntimeError("unsupported_operation", `${what} is not supported by jai`);
  return {
    capabilities: JAI_INTERACTIVE_CAPABILITIES,
    events: q.events,
    async send(input: RunInput): Promise<SendReceipt> {
      if (ended) throw new AgentRuntimeError("run_closed", "jai session is closed");
      if (!(await ready)) {
        if (ended) throw new AgentRuntimeError("run_closed", "jai session is closed");
        return { accepted: false, code: "crashed", reason: "jai session did not start" };
      }
      const atts = input.attachments ?? [];
      const body = withPathText(input.text, atts.map((a) => a.path));
      const queued = session.state === "busy";
      const wait = queued ? null : new Promise<SendReceipt>((res) => { receiptWait = res; });
      if (!session.send(body, { text: input.text, from: CLIENT, ...(atts.length > 0 ? { attachments: atts.map((a) => ({ ...a.ref })) } : {}) })) {
        receiptWait = null;
        if (ended) throw new AgentRuntimeError("run_closed", "jai session is closed");
        return { accepted: false, code: "crashed", reason: "jai session is not accepting input" };
      }
      return wait ? wait : { accepted: true, queued: true };
    },
    async interrupt() {
      if (ended || session.state !== "busy") throw new AgentRuntimeError("not_running", "no turn to interrupt");
      if (!(await session.interrupt())) throw new AgentRuntimeError("not_running", "no turn to interrupt");
    },
    async setModel(modelValue) {
      if (!(await session.setModel(modelValue ?? undefined))) throw new AgentRuntimeError("plugin_error", "jai rejected the model change");
    },
    async setPermissionMode() { throw unsupported("setPermissionMode"); },
    async close() {
      signal.removeEventListener("abort", onAbort);
      await session.stop();
      status("stopped");
      finish({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt, reason: "closed", ...(session.sessionId ? { providerSessionId: session.sessionId } : {}) } });
    },
  };
}
