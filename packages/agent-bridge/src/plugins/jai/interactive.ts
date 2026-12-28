import { assertJaiLaunchInput } from "./launch-input.js";
/**
 * 対話: 1 回の query に続けて発言を送る。resume は保存済みの sessionId（project は足さない = 元の認証のまま）。
 * start は発言を受けない（input は空）。起動が済んだ事は最初の `status: idle` で知らせ、それまでの send は待たせる。
 * 発言の受け取り: send は子へ書けた所ですぐ accepted を返す（書けなければ accepted:false）。started は、その発言の run が始まった時 ok:true。
 * 待機中の send は 30 秒 run.started が来なければ ok:false（状態は ready に戻り、turn_start_timeout の notice）。止めた・落ちた時も必ず ok:false。
 * run 中の send は queued:true。SDK は、道具の区切りで待っている発言を今の run に入れ（合流。発言 2 つに turn_end は 1 回）、区切りが来ないまま run が終われば、
 * 続けて次の run を始める。started は、合流した時か、その run が始まった時 ok:true（発言の id で照らす）。
 */
import { AgentRuntimeError, type AgentHandle, type HandleCapabilities, type RunErrorCode, type RunInput, type RunRequest, type SendReceipt, type SendStarted } from "../../runtime/index.ts";
import type { RunEnd, RuntimeEvent } from "../../runtime/events.ts";
import { EventQueue, makeSession, toRuntime, withPathText, type JaiRunDeps } from "./common.js";
import { JAI_AUTO_ALLOW_MODES } from "./permission.js";

const CLIENT = { kind: "user" } as const;
type StatusState = Extract<RuntimeEvent, { kind: "status" }>["state"];

/** steer: run 中の発言は、道具の区切りで今の run に入る（届け方は SDK の delivery: next）。 */
export const JAI_INTERACTIVE_CAPABILITIES: HandleCapabilities = { interrupt: true, setModel: "next_turn", setPermissionMode: false, steer: true, images: false, contextUsage: false, resume: true };

export function startInteractive(deps: JaiRunDeps, request: RunRequest, signal: AbortSignal): AgentHandle {
  assertJaiLaunchInput(request, deps.catalog ?? null);
  if (request.input.text !== "" || (request.input.attachments?.length ?? 0) > 0) throw new AgentRuntimeError("invalid_request", "interactive start takes no input; use send");
  const q = new EventQueue();
  const startedAt = Date.now();
  const autoAllow = JAI_AUTO_ALLOW_MODES.has(request.permissionPolicy.mode);
  let ended = false;
  let lastPid = -1;
  let lastStatus: StatusState | null = null;
  /** 開いている問い（数でなく id の集合。落ちて全部閉じた後に、前の問いの後始末が遅れて来ても狂わない）。 */
  const openAsks = new Set<string>();
  let announcedId: string | null = null;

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
  /** 今の子の終わりを pid つきで 1 回だけ知らせる（子ごとに 1 回。次の onSpawn より前） */
  let liveChild: number | null = null;
  const exitChild = () => {
    if (liveChild === null) return;
    const pid = liveChild;
    liveChild = null;
    try { request.hooks?.onExit?.(pid); } catch { /* host の例外は会話を止めない */ }
  };
  const finish = (end: RunEnd) => {
    if (ended) return;
    ended = true;
    exitChild();
    q.push(end);
    q.end();
  };
  const fail = (code: RunErrorCode, message: string) => {
    status("error");
    finish({ kind: "run_end", result: { outcome: "error", durationMs: Date.now() - startedAt, error: { code, message } } });
  };
  const session = makeSession(deps, request, {
    instructions: request.instructions,
    // 明示の auto の時だけ SDK の mode auto を渡す（bypassPermissions は下の decide の allow のまま）
    ...(request.permissionPolicy.mode === "auto" ? { mode: "auto" as const } : {}),
    emit: (outs) => {
      for (const o of outs) {
        const e = toRuntime(o);
        if (!e || ended) continue;
        // status は 1 か所（ここ）で出す。run.started の running は、問いの待ちの間は waiting_ask を優先する
        if (e.kind === "status") { status(openAsks.size > 0 ? "waiting_ask" : e.state); continue; }
        q.push(e);
      }
    },
    decide: async (ask, sig) => {
      if (autoAllow) return { decision: "allow" };
      openAsks.add(ask.askId);
      status("waiting_ask");
      try {
        // SDK の canUseTool は道具の許可だけ。質問に当たる道具名だけ、既存の ApprovalRequest.kind へ写す（wire は変えない）。
        // 答えは Claude と同じく updatedInput.answers で子へ返す（PermissionResult に答えの欄は無い。label は ", " で結ぶ）。
        const kind = ask.toolName === "AskUserQuestion" ? "question" : "permission";
        const r = await deps.agent.approval({ askId: ask.askId, toolName: ask.toolName, input: ask.input, mode: "interactive", kind, signal: sig });
        if (kind === "question") {
          if (r.decision === "answer") {
            const joined: Record<string, string> = {};
            for (const [q, v] of Object.entries(r.answers)) joined[q] = (typeof v === "string" ? [v] : [...v]).join(", ");
            return { decision: "allow", updatedInput: { ...ask.input, answers: joined } };
          }
          // 質問への allow は許可と取り違えない。deny の理由は残す。
          return { decision: "deny", reason: r.decision === "deny" && r.reason ? r.reason : "denied" };
        }
        if (r.decision === "allow") return { decision: "allow", ...(r.updatedInput ? { updatedInput: r.updatedInput } : {}) };
        return { decision: "deny", ...(r.decision === "deny" && r.reason ? { reason: r.reason } : {}) };
      } finally {
        // 全部閉じた後（onAsksCancelled）に来た後始末では、もう集合に無い。その時は状態を触らない
        if (openAsks.delete(ask.askId) && openAsks.size === 0 && session.state === "busy") status("running");
      }
    },
    onSessionId: announceId,
    onUsage: (r) => { if (!ended) request.providerOptions?.jai?.onUsage?.(r); },
    onAsksCancelled: () => openAsks.clear(),
    onChildExit: () => exitChild(),
    onProcess: (pid) => {
      if (ended || pid === lastPid) return;
      exitChild();
      lastPid = pid;
      liveChild = pid;
      request.hooks?.onSpawn?.({ pid, pgid: pid });
    },
    onStateChange: (next) => {
      if (next === "ready") status("idle");
      else if (next === "starting") status("starting");
    },
    onFail: (_code, text, runCode) => fail(runCode, text),
  });
  const ready = Promise.resolve().then(() => (ended ? { ok: false as const, reason: "state" as const, message: "closed" } : session.start())).then((r) => {
    if (ended) return false;
    if (!r.ok) {
      fail(r.code ?? "crashed", r.message ?? "start failed");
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
      let settle!: (s: SendStarted) => void;
      const started = new Promise<SendStarted>((res) => { settle = res; });
      const sent = session.send(body, { text: input.text, from: CLIENT, ...(atts.length > 0 ? { attachments: atts.map((a) => ({ ...a.ref })) } : {}) }, (r) =>
        settle(r.ok ? r
          : r.why === "timeout" ? { ok: false, code: "timed_out", reason: "jai did not acknowledge the input in time" }
          : { ok: false, code: "crashed", reason: "jai stopped before taking the input" }));
      if (!sent) {
        if (ended) throw new AgentRuntimeError("run_closed", "jai session is closed");
        return { accepted: false, code: "crashed", reason: "jai session is not accepting input" };
      }
      return { accepted: true, queued, started };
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
