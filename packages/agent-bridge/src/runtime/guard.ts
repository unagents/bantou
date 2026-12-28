import { AgentRuntimeError, wrapPluginError, type RunErrorCode } from "./errors.ts";
import type { AgentHandle, AgentInstance, AgentLogger, ApprovalDecision, ApprovalRequest, ProbeResult, RunHooks, RunInput, RunMode, SendReceipt } from "./contract.ts";
import { KUROCO_STOP_UNCONFIRMED, type RunEnd, type RuntimeEvent } from "./events.ts";
import { validateCatalog, type AgentManifest } from "./manifest.ts";
import { findUnsupportedKeyword, validateAgainstSchema } from "./schema.ts";

export type GuardOptions = {
  mode?: RunMode;
  outputSchema?: Record<string, unknown>;
  /** 包みが plugin に渡した hooks の状態。finish が onExit を終端より前に同期で呼ぶのに使う */
  process?: ProcessState;
  /** 閉じる時の上限（ms）。plugin の close と、その間の event をここまで待つ。越えたら終端を出して返す。既定 DEFAULT_CLOSE_GRACE_MS（registry を通した会話は CONVERSATION_CLOSE_GRACE_MS） */
  closeGraceMs?: number;
  /** 読まれない event の溜まりの上限。越えたら plugin からの取り出しを止める。既定 MAX_BUFFERED_EVENTS */
  maxBuffered?: number;
  /** send の返事を待つ上限（ms）。越えたら「結末が分からない」失敗（timed_out）で返し、送り直さない。既定 DEFAULT_SEND_TIMEOUT_MS */
  sendTimeoutMs?: number;
  agentId?: string;
  /** 順を待っている許可の問い（registry が作り、approval の包みと分け合う） */
  asks?: AskGate;
};
export const MAX_BUFFERED_EVENTS = 1000;
export const DEFAULT_SEND_TIMEOUT_MS = 60_000;
/** 閉じる上限の既定（worker） */
export const DEFAULT_CLOSE_GRACE_MS = 5000;
/** 閉じる上限の既定（会話）。子の段（stdin を閉じて 5 秒で SIGTERM、さらに 3 秒で SIGKILL）が収まる長さ。作業中の turn・会話の記録を書き終える間を残す */
export const CONVERSATION_CLOSE_GRACE_MS = 9000;
/** 閉じている間に続けて引く件数。越えたら 1 度 macrotask へ譲る（microtask だけで出し続ける plugin に、上限の timer を止めさせない） */
const CLOSING_BURST = 200;
/** plugin の close が済んだ後、event の来ない macrotask がこの回数続いたら、出し終えたと見る */
const QUIET_TURNS = 2;
const OUTCOMES: readonly string[] = ["ok", "error", "cancelled"];
/** terminated = 終端を出した後。以後の onSpawn・onExit は host へ届けない。live = 今生きている子の pid（無ければ null）。 */
export type ProcessState = { spawned: boolean; exited: boolean; terminated: boolean; live: number | null; absorbExit: boolean; fireExit(byWrapper?: boolean): void };

/**
 * host の hooks を包む。
 *  - interactive: onSpawn は plugin が子を起こすたびに届ける（起こし直しで複数回）。onExit はその子が終わるたびに 1 回で、次の onSpawn より前
 *    （plugin が onExit を呼ばずに次の子を起こした時は、包みが先に onExit を届ける）。同じ pid の二重の onSpawn は 1 回にまとめる。
 *  - onExit(pid) の pid が今の子と違えば捨てる（旧い子の遅れた知らせが新しい子の記録を消さない）。pid の無い onExit は、包みが旧い子の分を先に届けていれば 1 回だけ吸収する。
 *  - worker: onSpawn・onExit は run ごとに 1 回ずつ。
 *  - 終端の前に、最後の子の onExit を必ず 1 回（guardHandle が同期で呼ぶ）。終端の後の onSpawn・onExit は host へ届けない。
 * host の hook の例外は run を壊さない。
 */
export function wrapHooks(hooks: RunHooks | undefined, logger?: AgentLogger, mode: RunMode = "interactive"): { hooks: RunHooks; state: ProcessState } {
  const state: ProcessState = {
    spawned: false,
    exited: false,
    terminated: false,
    live: null,
    absorbExit: false, // 包みが先に旧い子の onExit を届けた。その子の遅れた pid 無しの onExit を 1 回だけ吸収する
    fireExit(byWrapper = false) {
      if (state.live === null || state.terminated) return;
      state.live = null;
      if (byWrapper) state.absorbExit = true;
      state.exited = true;
      try { hooks?.onExit?.(); } catch { /* host の hook の例外は無視 */ }
    },
  };
  return {
    state,
    hooks: {
      onSpawn(p) {
        if (state.terminated) { try { logger?.warn("onSpawn after the run ended (not forwarded to host)", { pid: p?.pid }); } catch { /* 無視 */ } return; }
        if (mode === "worker" && state.spawned) return;
        if (state.live !== null && state.live === p?.pid) return; // 同じ子の二重の知らせ
        state.fireExit(true); // 前の子の onExit は次の onSpawn より前
        state.spawned = true;
        state.exited = false;
        state.live = p?.pid ?? -1;
        try { hooks?.onSpawn?.(p); } catch { /* 無視 */ }
      },
      onExit(pid) {
        if (typeof pid === "number" && state.live !== null && state.live !== -1 && pid !== state.live) { state.absorbExit = false; return; } // 旧い子の遅れた onExit
        if (pid === undefined && state.absorbExit) { state.absorbExit = false; return; } // 包みが届け済みの旧い子の分
        state.fireExit();
      },
      onRawLine(line) { try { hooks?.onRawLine?.(line); } catch { /* 無視 */ } },
    },
  };
}

/** event の順を待っている許可の問い（instance に 1 つ）。hold で預け、包みが印（ask_order）を配る所で reach を呼ぶ。 */
export type AskGate = {
  hold(req: ApprovalRequest, show: () => Promise<ApprovalDecision>): Promise<ApprovalDecision>;
  reach(askId: string): void;
  /** run の始まり。返る物を run の終わりで 1 回呼ぶ。動いている run が無くなったら、印の届かなかった問いを断る（返事を待ち続けない） */
  run(): () => void;
};
export function createAskGate(): AskGate {
  type Entry = { show(): void; cancel(): void };
  const waiting = new Map<string, Entry[]>();
  let runs = 0;
  const remove = (askId: string, entry: Entry) => {
    const rest = (waiting.get(askId) ?? []).filter((x) => x !== entry);
    if (rest.length) waiting.set(askId, rest);
    else waiting.delete(askId);
  };
  return {
    hold(req, show) {
      return new Promise((resolve, reject) => {
        // 見せる前に取り消された問い（止めた・落ちた・相手が取り下げた）は host に渡さない。札が残らない
        const cancelled = () => resolve({ decision: "deny", reason: "cancelled" });
        if (req.signal.aborted || runs === 0) return cancelled();
        const leave = () => { remove(req.askId, entry); req.signal.removeEventListener("abort", entry.cancel); };
        const entry: Entry = {
          show() {
            leave();
            try { show().then(resolve, reject); } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
          },
          cancel() { leave(); cancelled(); },
        };
        req.signal.addEventListener("abort", entry.cancel, { once: true });
        waiting.set(req.askId, [...(waiting.get(req.askId) ?? []), entry]);
      });
    },
    reach: (askId) => waiting.get(askId)?.[0]?.show(),
    run() {
      let open = true;
      runs++;
      return () => {
        if (!open) return;
        open = false;
        if (--runs === 0) for (const entry of [...waiting.values()].flat()) entry.cancel();
      };
    },
  };
}

const MAX_REASON = 200;
/** signal.reason を終端の reason にする（Error は message、文字列はそのまま、長さは切る）。無ければ "aborted"。 */
function abortReason(signal: AbortSignal): string {
  const r: unknown = signal.reason;
  let text: string | undefined;
  if (typeof r === "string") text = r;
  else if (r instanceof Error && !(r.name === "AbortError" && typeof DOMException !== "undefined" && r instanceof DOMException)) text = r.message;
  return text ? text.slice(0, MAX_REASON) : "aborted";
}
const codeOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const errEnd = (code: RunErrorCode, message: string, startedAt: number): RunEnd => ({ kind: "run_end", result: { outcome: "error", durationMs: Date.now() - startedAt, error: { code, message } } });

/** 終端の result を整える: structuredOutput は schema で検証済みの時だけ残す。durationMs が無ければ補う。 */
function normalizeEnd(ev: RunEnd, opts: GuardOptions, startedAt: number): RunEnd {
  const r = { ...ev.result };
  if (!OUTCOMES.includes(r.outcome as string)) { r.outcome = "error"; r.error = { code: "provider_error", message: `unknown outcome: ${String(r.outcome)}` }; delete r.structuredOutput; }
  if (r.durationMs === undefined) r.durationMs = Date.now() - startedAt;
  if (r.structuredOutput !== undefined) {
    const problem = opts.outputSchema ? validateAgainstSchema(r.structuredOutput, opts.outputSchema) : "no outputSchema requested";
    if (problem) {
      delete r.structuredOutput;
      if (opts.outputSchema && r.outcome === "ok") { r.outcome = "error"; r.error = { code: "output_invalid", message: problem }; }
    }
  }
  else if (opts.outputSchema && r.outcome === "ok") { r.outcome = "error"; r.error = { code: "output_invalid", message: "outputSchema was given but no structuredOutput" }; }
  if (r.outcome === "error" && !r.error) r.error = { code: "provider_error", message: "error without detail" };
  if (r.outcome !== "error") delete r.error;
  return { kind: "run_end", result: r };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** started は必ず決着する形にする: 形の違う返り・reject は ok:false（plugin_error）。 */
function normalizeStarted(p: Promise<unknown>, agentId?: string): Promise<{ ok: true } | { ok: false; code: RunErrorCode; reason: string }> {
  return Promise.resolve(p).then(
    (v) => {
      if (isObj(v) && v.ok === true) return { ok: true as const };
      if (isObj(v) && v.ok === false && typeof v.code === "string" && typeof v.reason === "string") return { ok: false as const, code: v.code as RunErrorCode, reason: v.reason };
      return { ok: false as const, code: "plugin_error" as RunErrorCode, reason: `invalid started result${agentId ? ` (${agentId})` : ""}` };
    },
    (e) => ({ ok: false as const, code: "plugin_error" as RunErrorCode, reason: codeOf(e) }),
  );
}
/** 受け取りの形を確かめる。形の違う物は plugin_error（黙って accepted にしない）。 */
function normalizeReceipt(r: unknown, agentId?: string): SendReceipt {
  if (isObj(r) && r.accepted === true && typeof r.queued === "boolean") {
    const ref = isObj(r.ref) && Object.values(r.ref).every((v) => typeof v === "string") ? (r.ref as Record<string, string>) : undefined;
    const base = ref ? { accepted: true as const, queued: r.queued, ref } : { accepted: true as const, queued: r.queued };
    if (r.started === undefined) return base;
    if (!(r.started instanceof Promise) && !(isObj(r.started) && typeof (r.started as { then?: unknown }).then === "function")) throw new AgentRuntimeError("plugin_error", "send returned an invalid receipt (started)", agentId);
    return { ...base, started: normalizeStarted(r.started as Promise<unknown>, agentId) };
  }
  if (isObj(r) && r.accepted === false && typeof r.code === "string" && typeof r.reason === "string") return { accepted: false, code: r.code as RunErrorCode, reason: r.reason, ...(r.interrupted === true ? { interrupted: true as const } : {}) };
  throw new AgentRuntimeError("plugin_error", "send returned an invalid receipt", agentId);
}

/**
 * plugin の handle の包み。次の事は plugin に任せず、ここで守る:
 *  - 終端（run_end）は必ず 1 回。2 回目以降と、終端の後の event は捨てる。終端無しで終わった・例外を投げた時は error の終端を作る。
 *  - 閉じる（close・signal の abort）: 新しい操作はすぐ断り、plugin の close が済むか closeGraceMs が来るまで plugin の event を流し続け、
 *    最後に cancelled の終端を 1 回出す。閉じ始めた後に plugin が出した run_end は cancelled に揃える（他の項目は残す）。
 *    閉じ始める前に包みが受けた run_end は、その理由のまま。plugin の close が返らない・stream が終わらない・例外を投げる時も、上限で終端を出す。
 *  - onExit（process があった時）は終端より前に、同期で、ちょうど 1 回。
 *  - 許可の問いは event と同じ順: 印（ask_order）より前の event を読む側が読み終えて次を待っている所で、問いを host に渡す。印は読む側に配らない。
 *    読む側がまだ居ない（最初の next が来ていない）時は、すぐ渡す。
 *  - event の順序は plugin の出した順のまま。読まれない event は捨てず、溜まりが上限を越えたら plugin からの取り出しを止める（終端・close・abort は止まっていても効く）。
 *  - events を途中でやめる（return）と run を閉じる（cancelled・理由つき）。next() の並行呼びは全部返る。
 *  - close は何度呼んでもよい（plugin の close は 1 回だけ）。返るのは終端を出した後。
 */
export function guardHandle(inner: AgentHandle, signal: AbortSignal, opts: GuardOptions = {}): AgentHandle {
  const mode = opts.mode ?? "interactive";
  const graceMs = opts.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;
  const maxBuffered = opts.maxBuffered ?? MAX_BUFFERED_EVENTS;
  const sendTimeoutMs = opts.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  const startedAt = Date.now();
  const asksDone = opts.asks?.run();
  const queue: RuntimeEvent[] = [];
  const waiters: Array<(r: IteratorResult<RuntimeEvent>) => void> = [];
  const resumeWaiters: Array<() => void> = []; // 溜まりの上限で止まっている取り出しと、その再開を待つ物
  const resume = () => { for (const r of resumeWaiters.splice(0)) r(); };
  let paused = false; // 溜まりの上限で取り出しを止めている
  let yielding = false; // 取り出しが macrotask へ譲っている
  let pulled = 0; // plugin から受けた event の数（閉じる時に、出し終えたかを見る）
  let streamEnded = false; // plugin の stream が終わった（例外も含む）。この後は取り出さない
  let ended = false; // 終端を出した
  let closingReason: string | null = null; // 閉じ始めた理由（終端の reason）。null = 閉じていない
  let done = false; // 読む側が終端まで読んだ、またはやめた
  let reading = false; // 読む側が events を読み始めた（最初の next）
  let closePromise: Promise<void> | null = null;
  let pluginIter: AsyncIterator<RuntimeEvent> | null = null;
  // send の返事を待つ間に来た event は、返事の後に渡す（終端・問いの取り消しは止めない）。
  // ただし、plugin が「まだ相手へ書かずに待っている」と知らせた間（send_wait）の event は、その発言が原因ではないので溜めない。
  let sending = 0;
  let sendWaits = false;
  let recording = 0; // 返事を返した直後。受け手がその発言を記録し終える（次の macrotask）まで、後から来た event も溜める
  const holding = () => recording > 0 || (sending > 0 && !sendWaits);
  const held: RuntimeEvent[] = [];
  const sendTimers = new Set<ReturnType<typeof setTimeout>>(); // 終端で消す（返らない send の timer が process を引き止めない）
  const flushHeld = () => {
    if (holding() || !held.length) return;
    queue.push(...held.splice(0));
    drain();
    resume();
  };

  /** 閉じている間は、plugin の終わりの event が溜まりの上限に詰まらない様に、上限をもう 1 つ分だけ広げる（無制限にはしない）。 */
  const bufferLimit = () => (closingReason === null ? maxBuffered : maxBuffered * 2);
  const drain = () => {
    while (waiters.length && !done && queue.length) {
      const ev = queue.shift()!;
      if (ev.kind === "ask_order") { opts.asks?.reach(ev.askId); continue; } // 読む側は次を待っている = ここまでの event は読み終えた
      if (ev.kind === "run_end") done = true; // 終端を渡したら、後ろに何が残っていても配らない
      waiters.shift()!({ value: ev, done: false });
    }
    if (done) { for (const w of waiters.splice(0)) w({ value: undefined, done: true }); queue.length = 0; }
    if (queue.length < bufferLimit()) resume();
  };
  /** すぐ（同期で）呼び、失敗は握る。plugin の close を遅らせると、その間に来た問いが host に届く */
  const swallow = (f: () => unknown): Promise<void> => new Promise((r) => r(f())).then(() => undefined, () => undefined);
  const macrotask = () => new Promise<void>((r) => setTimeout(r, 0));
  /** plugin の close が済んだ後、plugin がもう出してある event を受け終えるまで待つ（終端・stream の終わり・何も来ない turn が続く、のどれか）。 */
  const settled = async () => {
    for (let quiet = 0; !ended && !streamEnded && quiet < QUIET_TURNS; ) {
      const before = pulled;
      if (paused) await new Promise<void>((r) => resumeWaiters.push(r)); // 読まれるまで（上限が来れば終端で解ける）
      else await macrotask();
      quiet = pulled === before && !paused && !yielding ? quiet + 1 : 0;
    }
  };
  /** plugin の close を 1 回だけ呼び、済むか上限まで待つ。閉じている時は、最後に終端を出す（plugin が run_end を先に出していれば何もしない）。 */
  const closeInner = (): Promise<void> => (closePromise ??= (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((r) => { timer = setTimeout(r, graceMs); });
    try {
      await Promise.race([swallow(() => inner.close()).then(() => (closingReason === null ? undefined : settled())), grace]);
    } finally {
      clearTimeout(timer);
    }
    if (closingReason !== null) finish(cancelled(closingReason));
  })());
  /** 閉じ始める。終端はすぐには出さない（closeInner の最後か、plugin の run_end で出す）。 */
  const beginClose = (reason: string): Promise<void> => {
    if (!ended && closingReason === null) {
      closingReason = reason;
      signal.removeEventListener("abort", onAbort);
      resume(); // 上限で止まっている取り出しを、広げた上限で動かす
    }
    return closeInner();
  };
  const finish = (end: RunEnd) => {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", onAbort);
    for (const t of sendTimers) clearTimeout(t);
    sendTimers.clear();
    opts.process?.fireExit();
    if (opts.process) opts.process.terminated = true;
    queue.push(...held.splice(0));
    queue.push(end);
    drain();
    asksDone?.();
    resume();
    void swallow(() => pluginIter?.return?.()); // 返らなくても待たない。終端の前に呼ぶと、閉じる間の event が切れる
    void closeInner();
  };
  const cancelled = (reason: string): RunEnd => ({ kind: "run_end", result: { outcome: "cancelled", durationMs: Date.now() - startedAt, reason } });
  /** 閉じ始めた後の run_end: 終わりの理由は cancelled に揃え、会話の id・本文・使用量などは残す。 */
  const closedEnd = (ev: RunEnd, reason: string): RunEnd => ev.decidedBeforeStop === true && ev.result.outcome !== "cancelled"
    ? { ...normalizeEnd(ev, opts, startedAt), decidedBeforeStop: true }
    : ev.result.outcome === "error" && ev.result.reason === KUROCO_STOP_UNCONFIRMED
      ? normalizeEnd(ev, opts, startedAt) // 終了を確認できなかった印は cancelled に替えない（止まった証明が無いまま、通常の cancelled に見せない）
      : normalizeEnd({ kind: "run_end", result: { ...ev.result, outcome: "cancelled", reason } }, opts, startedAt);
  /** stream が終端無しで終わった・例外を投げた。閉じている時は、plugin の close が済むのを待って cancelled で終わる（closeInner が出す）。 */
  const streamDown = (message: string) => {
    streamEnded = true;
    if (closingReason === null) finish(errEnd("crashed", message, startedAt));
  };
  function onAbort() { void beginClose(abortReason(signal)); }

  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });

  try { pluginIter = inner.events[Symbol.asyncIterator](); } catch (e) { streamDown(codeOf(e)); }

  void (async () => {
    if (!pluginIter) return;
    let burst = 0; // 閉じている間に、macrotask へ譲らずに引いた件数
    try {
      while (!ended) {
        while (!ended && queue.length + held.length >= bufferLimit()) { paused = true; await new Promise<void>((r) => resumeWaiters.push(r)); paused = false; }
        if (ended) return;
        if (closingReason !== null && ++burst > CLOSING_BURST) {
          burst = 0;
          yielding = true;
          await macrotask();
          yielding = false;
          if (ended) return;
        }
        const r = await pluginIter.next();
        if (ended) return;
        if (r.done) break; // 終わった stream は、閉じている間も二度と引かない（引き続けると event loop を塞ぎ、上限の timer が動かない）
        pulled++;
        const ev = r.value;
        if (ev.kind === "run_end") { finish(closingReason === null ? normalizeEnd(ev, opts, startedAt) : closedEnd(ev, closingReason)); return; }
        if (ev.kind === "send_wait") {
          sendWaits = ev.waiting;
          // 溜めた物は次の macrotask で流す（先に返事を返した発言の続き = user_message 等を、受け手が出し終えてから）
          if (sendWaits) setImmediate(flushHeld);
          continue;
        }
        // まだ誰も events を読んでいない host には、守る順が無い。待つと問いが止まったままになるので、すぐ渡す
        if (ev.kind === "ask_order" && !reading) { opts.asks?.reach(ev.askId); continue; }
        // 送信中に問いが来たら、溜めた物ごと先に渡す。送信の返事が問いの答えを待っている事が在り（Codex の追加の発言）、待つと両方止まる
        if (ev.kind === "ask_order" && sending > 0) { queue.push(...held.splice(0), ev); drain(); continue; }
        // 溜めた物が残っている間は、送信中でなくても必ず後ろに積む（追い越さない）。取り消しも同じ。
        // 送信中で溜めが空の時だけ、問いの取り消しは止めずに通す（追い越す相手が無い）。
        if (held.length > 0 || (holding() && !(ev.kind === "ask_resolved" && ev.decision === "cancelled"))) { held.push(ev); continue; }
        queue.push(ev);
        drain();
      }
      streamDown("stream ended without terminal event");
    } catch (e) {
      streamDown(codeOf(e));
    }
  })();

  let consumed = false;
  const events: AsyncIterable<RuntimeEvent> = {
    [Symbol.asyncIterator]() {
      if (consumed) throw new AgentRuntimeError("run_closed", "events can be iterated once");
      consumed = true;
      return {
        next() {
          reading = true;
          return new Promise<IteratorResult<RuntimeEvent>>((resolve) => { waiters.push(resolve); drain(); });
        },
        async return() {
          if (!ended) finish(cancelled(closingReason ?? "events iteration stopped")); // 読む側が居ないので、流し切るのを待たない
          done = true;
          drain();
          await closeInner();
          return { value: undefined, done: true };
        },
      };
    },
  };

  const closed = () => ended || closingReason !== null; // 閉じ始めたら、新しい操作は受けない
  const wrap = <T>(what: string, f: () => Promise<T>): Promise<T> => Promise.resolve().then(f).catch((e) => { throw wrapPluginError(e, what, opts.agentId); });
  return {
    get capabilities() { return inner.capabilities; },
    events,
    async send(input: RunInput): Promise<SendReceipt> {
      if (closed()) throw new AgentRuntimeError("run_closed", "run already ended", opts.agentId);
      if (mode === "worker") throw new AgentRuntimeError("unsupported_mode", "worker run takes input only at start", opts.agentId);
      sending++;
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const sent = wrap("send", () => inner.send(input));
        const timedOut = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), sendTimeoutMs); sendTimers.add(timer); });
        try {
          const r = await Promise.race([sent, timedOut]);
          if (r === "timeout") {
            sent.catch(() => undefined); // 遅れた結末は捨てる（二重に返さない・送り直さない）
            return { accepted: false, code: "timed_out", reason: "send outcome unknown (timed out); not retried" };
          }
          return normalizeReceipt(r, opts.agentId);
        } finally { clearTimeout(timer); if (timer) sendTimers.delete(timer); }
      } finally {
        sending--;
        // 流す時機: 返事を受けた側は microtask だけで続き（user_message 等）を出し終えるので、次の macrotask で流せば
        // 時間に頼らず「受け手の継続の後」になる。溜めが残る間は新しい event も後ろに積むので順は崩れない。
        // setTimeout(0) は 1 ms 以上かかり、返事の後に来た event まで遅らせるので使わない。
        recording++;
        setImmediate(() => { recording--; flushHeld(); });
      }
    },
    async interrupt() {
      if (closed()) return;
      await wrap("interrupt", () => inner.interrupt());
    },
    async setModel(modelValue: string | null) {
      if (closed()) throw new AgentRuntimeError("run_closed", "run already ended", opts.agentId);
      if (typeof inner.setModel !== "function") throw new AgentRuntimeError("unsupported_operation", "setModel is not supported", opts.agentId);
      await wrap("setModel", () => inner.setModel(modelValue));
    },
    async setPermissionMode(mode: string) {
      if (closed()) throw new AgentRuntimeError("run_closed", "run already ended", opts.agentId);
      if (typeof inner.setPermissionMode !== "function") throw new AgentRuntimeError("unsupported_operation", "setPermissionMode is not supported", opts.agentId);
      await wrap("setPermissionMode", () => inner.setPermissionMode(mode));
    },
    async close() {
      await beginClose("closed");
    },
  };
}

export function guardInstance(manifest: AgentManifest, inst: AgentInstance, defaultCloseGraceMs?: number, logger?: AgentLogger, asks?: AskGate): AgentInstance {
  const id = manifest.id;
  return {
    probe: async (host) => {
      let r: ProbeResult;
      try { r = await inst.probe(host); } catch (e) { throw wrapPluginError(e, "probe", id); }
      if (r && r.available === true && r.catalog) {
        try { return { ...r, catalog: validateCatalog(r.catalog) }; } catch (e) { try { logger?.warn("probe catalog is invalid (dropped)", { agentId: id, error: codeOf(e) }); } catch { /* 無視 */ } const { catalog: _drop, ...rest } = r; return rest; }
      }
      return r;
    },
    start(request, signal) {
      const caps = manifest.capabilities;
      if (request.mode !== "interactive" && request.mode !== "worker") throw new AgentRuntimeError("invalid_request", `unknown mode: ${String(request.mode)}`, id);
      if (request.mode === "interactive" && !caps.interactive) throw new AgentRuntimeError("unsupported_mode", `${id} is not interactive`, id);
      if (request.mode === "worker" && !caps.worker) throw new AgentRuntimeError("unsupported_mode", `${id} has no worker mode`, id);
      if (request.mode === "interactive" && (request.input?.text !== "" || request.input?.attachments?.length)) throw new AgentRuntimeError("invalid_request", "interactive start takes no input (send it after start)", id);
      if (request.resumeRef && !caps.resume) throw new AgentRuntimeError("invalid_request", `${id} cannot resume`, id);
      if (request.outputSchema !== undefined) {
        const bad = findUnsupportedKeyword(request.outputSchema);
        if (bad) throw new AgentRuntimeError("invalid_request", `outputSchema: ${bad}`, id);
      }
      const { hooks, state } = wrapHooks(request.hooks, logger, request.mode);
      let inner: AgentHandle;
      try { inner = inst.start({ ...request, hooks }, signal); } catch (e) { throw wrapPluginError(e, "start", id); }
      return guardHandle(inner, signal, { mode: request.mode, outputSchema: request.outputSchema, process: state, closeGraceMs: request.closeGraceMs ?? defaultCloseGraceMs ?? (request.mode === "interactive" ? CONVERSATION_CLOSE_GRACE_MS : undefined), sendTimeoutMs: request.sendTimeoutMs, agentId: id, ...(asks ? { asks } : {}) });
    },
  };
}
