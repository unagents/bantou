/**
 * JAI の 1 会話（実行子 1 つ）の持ち主。center の supervisor と plugin の interactive・run が同じ物を使う。
 * 持つ物: 実行子との送受信、run の状態（starting / ready / busy / stopped / failed）、許可の問いの往復と取り消し、割り込み、model の変更、
 *         実行子の crash の扱い（resume で起こし直す回数の上限）。
 * 持たない物（呼ぶ側）: hub・ask-broker・buffer の上限・process-guard・session の保存。呼ぶ側の事情は callback で受ける（center の型を import しない）。
 * 会話の本文・実行子の stderr は log に出さない。
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AttachmentRef, ClientRef, ConversationEventBody } from "../../runtime/events.ts";
import type { NormalizedOutput } from "../../runtime/normalize.ts";
import { createEventBuilder } from "../../runtime/event-build.ts";
import type { JaiUsageReport } from "./context-usage.ts";
import { jaiEventShape } from "./event-shape.js";
import { createJaiNormalizer, type JaiNormalizer } from "./normalizer.js";
import { startJaiSdkChild, type JaiSdkDriver, type JaiSdkDriverOptions, type JaiSdkExit, type JaiSdkStartResult } from "./sdk-driver.js";
import type { JaiEvent, PermissionResult } from "./sdk-types.js";
import type { JaiChildFatal, JaiChildStart, JaiPermissionAsk } from "./session-child.js";
import { jaiFatalDiag, jaiSafeName, jaiStartCauseOf, jaiStartCode, jaiStartText, jaiStartTextByName, type JaiStartCause } from "./start-failure.ts";
import type { RunErrorCode } from "../../runtime/errors.ts";

export const DEFAULT_JAI_READY_TIMEOUT_MS = 60_000;
export const DEFAULT_JAI_TURN_START_TIMEOUT_MS = 30_000;

export type JaiSessionState = "starting" | "ready" | "busy" | "stopped" | "failed";
const RUN_ENDS: ReadonlySet<string> = new Set(["run.completed", "run.failed", "run.cancelled", "run.limitReached"]);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 許可の問いの答え（呼ぶ側が決める）。updatedInput は変更が在る時だけ渡す。 */
export type JaiApprovalAnswer = { decision: "allow"; updatedInput?: Record<string, unknown> } | { decision: "deny"; reason?: string };
export type JaiApprovalAsk = { askId: string; toolUseId: string; toolName: string; input: Record<string, unknown> };
export type JaiStartPlan = { options: Omit<JaiChildStart, "cwd" | "resume" | "model">; notices?: { level: "info" | "warn" | "error"; code: string; text: string }[] };
/** code = 契約の code（原因から決める。文からは決めない）。 */
export type JaiSessionStartResult = { ok: true } | { ok: false; reason: "spawn" | "initialize" | "state"; message?: string; code?: RunErrorCode };
/** 送った発言の結末。started = その発言の run が始まった・動いている run に入った。 */
export type JaiInputOutcome = { ok: true } | { ok: false; why: "timeout" | "dropped" };

export interface JaiSessionOptions {
  /** 実行子を起こす実行 file と引数・環境（Center の自己起動 / Node の独立 entry）。 */
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 起動ごとに呼ぶ（SDK の Options の組み立ては呼ぶ側）。 */
  plan(): JaiStartPlan;
  model?: string;
  resumeSessionId?: string;
  /** 発言の id の頭（試験で id を固定する時だけ渡す）。無ければ、この object だけの語（randomUUID）を使う。 */
  inputIdPrefix?: string;
  /** 正規化済みの出力（hub に流す物）。 */
  emit(out: NormalizedOutput[]): void;
  /** 許可の問い。signal は問いの取り消し。投げる・取り消しは deny として答える（fail closed）。 */
  decide(ask: JaiApprovalAsk, signal: AbortSignal): Promise<JaiApprovalAnswer>;
  /** 開いている許可の問いを全部閉じた（呼ぶ側の broker も閉じる契機）。 */
  onAsksCancelled?(): void;
  /** 実行子の pid と会話の id が分かった（guard の claim.attach の契機）。 */
  onProcess?(pid: number, sessionId: string | null): void;
  onStateChange?(state: JaiSessionState, prev: JaiSessionState): void;
  /** 開始 / 再開した（budget の running の契機）と、止まった・失敗した（budget の stopped の契機）。 */
  onRunning?(): void;
  onStopped?(): void;
  onTurnStart?(ok: boolean, why?: "timeout" | "dropped"): void;
  onSessionId?(id: string, prev: string | null): void;
  /** 使用量の知らせ（Issue #23）。会話の stream（emit）には流さない。起こし直した前の子の物は渡さない。 */
  onUsage?(r: JaiUsageReport): void;
  onRestart?(info: { attempt: number; sessionId: string | null }): void;
  /** 実行子の終了（起こし直しの前）。run の層が `crashed` を決める為の知らせ。 */
  onChildExit?(info: { code: number | null; signal: string | null; protocolBroken: boolean; willRestart: boolean }): void;
  /** 失敗で終わった（fail の code と文、契約の code）。 */
  onFail?(code: string, text: string, runCode: RunErrorCode): void;
  readyTimeoutMs?: number;
  turnStartTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: JaiSdkDriverOptions) => JaiSdkDriver;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface JaiSession {
  start(): Promise<JaiSessionStartResult>;
  /**
   * 発言を送る。送れた時だけ user_message を出す。
   * onOutcome は、送れた発言ごとに 1 回: run が始まった・動いている run に合流した（SDK は道具の区切りで、待っている発言を今の run に入れる）・
   * 合図が来ない・止まった / 落ちた。発言の id で照らすので、合流した発言と次の発言を取り違えない。
   */
  send(body: string, user: { text: string; from: ClientRef; attachments?: AttachmentRef[] }, onOutcome?: (o: JaiInputOutcome) => void): boolean;
  /**
   * 今の run を中断する（子へ interrupt を送り、その答えの ok を返す）。その時に開いている許可の問いは、画面の側（decide の signal）を
   * すぐ取り消し、子への deny cancelled は interrupt の答え（か時間切れ・子の終了）の後に返す。答えを待つ間に来た問いは閉じない。
   */
  interrupt(): Promise<boolean>;
  setModel(model: string | undefined): Promise<boolean>;
  stop(): Promise<void>;
  /** 呼ぶ側の事情の notice を出す。 */
  notice(level: "info" | "warn" | "error", code: string, text: string): void;
  readonly state: JaiSessionState;
  readonly sessionId: string | null;
  readonly pid: number | undefined;
  readonly restarts: number;
}

const startError = (r: Extract<JaiSdkStartResult, { ok: false }>): { code: RunErrorCode; message: string } => {
  if (r.kind !== "error") return { code: "crashed", message: `start: ${r.kind}` };
  const cause: JaiStartCause | undefined = r.cause ?? jaiStartCauseOf({ kind: r.hostKind, code: r.code, message: r.message });
  // SDK・OS の文は出さない（path・設定の値・鍵を写し得る）。名前も、こちらが知っている語だけ
  const name = jaiSafeName(r.code ?? r.hostKind);
  const text = jaiStartText(cause) ?? jaiStartTextByName(name);
  return { code: jaiStartCode(cause), message: `start: ${name} ${text}` };
};

export function createJaiSession(o: JaiSessionOptions): JaiSession {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startJaiSdkChild;
  let state: JaiSessionState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeSessionId ?? null;
  let driver: JaiSdkDriver | null = null;
  let normalizer: JaiNormalizer = createJaiNormalizer({ now, sessionId: sessionId ?? "" });
  let stopping = false;
  let launching = false;
  let protocolBroken = false;
  let restarts = 0;
  let model = o.model;
  /** run 中に替えた model を、まだ SDK へ送っていない。 */
  let pendingModel = false;
  let askSeq = 0;
  let userSeq = 0;
  /** 発言の id の頭。SDK は、再開した会話に保存済みの id を拒否する（queueFull）。Center の起こし直しの後は連番が 1 に戻るので、この object だけの語を入れて、同じ id を送らない（#195）。 */
  const inputPrefix = o.inputIdPrefix ?? `u-${randomUUID()}-`;
  /** SDK に、この会話の記録が在る（続きから始められる）。記録は run の始まりに出来る。 */
  let recorded = o.resumeSessionId !== undefined;
  /** 送った発言のうち、まだ始まっていない物（発言の id → 結末の受け手）。 */
  const inputs = new Map<string, (r: JaiInputOutcome) => void>();
  /** 待機中に送った発言の run.started の待ち。 */
  let turnWait: NodeJS.Timeout | null = null;
  /** 開いている許可の問い（鍵は子の問いの id）。 */
  const asks = new Map<string, AbortController>();

  const setState = (next: JaiSessionState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    o.onStateChange?.(next, prev);
  };
  const eventBuilder = createEventBuilder({ now, sessionId: () => sessionId ?? "" });
  const pushEvent = (body: ConversationEventBody) => {
    o.emit([eventBuilder.ev(body)]);
  };
  const rememberSessionId = (id: string) => {
    if (!id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    normalizer = createJaiNormalizer({ now, sessionId: id, epoch: restarts });
    o.onProcess?.(driver?.pid ?? 0, id);
    o.onSessionId?.(id, prev);
  };
  const turnStarted = (ok: boolean, why?: "timeout" | "dropped") => {
    if (!turnWait) return;
    clearTimeout(turnWait);
    turnWait = null;
    o.onTurnStart?.(ok, why);
  };
  const settleInput = (id: string, r: JaiInputOutcome) => {
    const done = inputs.get(id);
    inputs.delete(id);
    done?.(r);
  };
  const dropInputs = () => {
    for (const id of [...inputs.keys()]) settleInput(id, { ok: false, why: "dropped" });
  };
  const denied = new Set<string>();
  /** interrupt の答えを待つ間、子への deny を止めている問い（問いの id → その子）。画面の問いは先に閉じ、deny は interrupt の後に返す。 */
  const held = new Map<string, JaiSdkDriver>();
  /** 未回答の問いを子へ明示の deny で返す。済みの答えは上書きしない。 */
  const denyAsk = (d: JaiSdkDriver | null, id: string, message: string) => {
    if (!d || d.exited || denied.has(id)) return;
    denied.add(id);
    d.permit(id, { behavior: "deny", message });
  };
  const abortAsks = () => {
    const d = driver;
    for (const id of [...asks.keys()]) {
      asks.get(id)?.abort();
      denyAsk(d, id, "cancelled");
    }
    asks.clear();
  };
  /** 今の子との間で開いている物を全部閉じる（終了・失敗・停止）。 */
  const dropRun = (result: "error" | "interrupted", reason?: string) => {
    abortAsks();
    o.onAsksCancelled?.();
    turnStarted(false, "dropped");
    dropInputs();
    const open = normalizer.closeOpen(true);
    if (open.length) o.emit(open);
    if (state === "busy") pushEvent({ kind: "turn_end", result, ...(reason ? { reason } : {}) });
  };

  const approve = async (d: JaiSdkDriver, p: JaiPermissionAsk) => {
    const input = p.input;
    const call = normalizer.toolCall(p.toolUseID, p.toolName, input);
    if (call.length) o.emit(call);
    const answer = (result: PermissionResult) => {
      if (driver !== d || d.exited || denied.has(p.id)) return;
      denied.add(p.id);
      d.permit(p.id, result);
    };
    const ac = new AbortController();
    asks.set(p.id, ac);
    let r: JaiApprovalAnswer;
    try {
      r = await o.decide({ askId: `jai-${++askSeq}-${p.toolUseID}`, toolUseId: p.toolUseID, toolName: p.toolName, input }, ac.signal);
    } catch {
      r = { decision: "deny", reason: "cancelled" };
    } finally {
      if (asks.get(p.id) === ac) asks.delete(p.id);
    }
    // 取り消された問いにも答えは 1 回返す（子は済んだ問いの答えを捨てる）。
    // interrupt が閉じた問いは、ここでは返さない（interrupt の答えの後に interrupt の側が deny を返す。先に返すと、子は問いを denied で閉じて run を普通に終える）
    if (ac.signal.aborted) {
      if (held.get(p.id) === d) return;
      return answer({ behavior: "deny", message: "cancelled" });
    }
    if (r.decision === "allow") {
      // core は updatedInput が在るだけで引数変更として拒むため、同値なら省略する。実際の変更は省略せず渡す。
      const changed = r.updatedInput !== undefined && !isDeepStrictEqual(r.updatedInput, input);
      return answer({ behavior: "allow", ...(changed ? { updatedInput: r.updatedInput } : {}) });
    }
    answer({ behavior: "deny", message: r.reason || "denied" });
  };

  /** 覚えている model を SDK へ送る。送れた・後で送る = true。 */
  const applyModel = async (d: JaiSdkDriver): Promise<boolean> => {
    pendingModel = false;
    const r = await d.setModel(model);
    if (r.ok) return true;
    if (r.kind === "error" && r.code === "busy") {
      pendingModel = true;
      return true;
    }
    return false;
  };

  const onEvent = (d: JaiSdkDriver, e: JaiEvent) => {
    if (e.type === "query.ready") return;
    // SDK の版が上がって増えた event は読み飛ばす。形の違う event は notice を出して続ける（本文は出さず、type の名前だけ）
    const shape = jaiEventShape(e);
    if (shape === "unknown") return;
    if (shape === "invalid") {
      const type = String((e as { type?: unknown }).type).slice(0, 64);
      log(`jai-session: 形の違う event を読み飛ばした ${type}`);
      pushEvent({ kind: "notice", level: "warn", code: "jai_invalid_message", text: `JAI の event の形が違うため読み飛ばしました: ${type}` });
      return;
    }
    if (e.type === "run.started") {
      recorded = true;
      turnStarted(true);
      if (state === "ready") setState("busy");
      for (const id of e.inputIds) settleInput(id, { ok: true });
    } else if (e.type === "input.delivered") settleInput(e.inputId, { ok: true });
    const out = normalizer.push(e);
    if (out.length) o.emit(out);
    if (RUN_ENDS.has(e.type)) {
      turnStarted(false);
      abortAsks();
      if (state === "busy") setState("ready");
      if (pendingModel && driver === d) void applyModel(d);
    }
  };

  const onFatal = (f: JaiChildFatal) => {
    // 文は設定の値を写し得るので、名前（既知の語だけ）を出す。この後、子は終わる（onExit が起こし直すか failed にする）
    const what = jaiSafeName(f.code ?? f.kind);
    // log には、原因を辿る為の診断を足す（文と、知らない code の値そのものは出さない。Issue #191）。notice は変えない
    log(`jai-session: SDK が失敗で終わった ${what} [${jaiFatalDiag(f)}]`);
    pushEvent({ kind: "notice", level: "warn", code: "jai_sdk_failed", text: `JAI の SDK が失敗で終わりました: ${what}` });
  };

  const launchInner = async (resume: string | null): Promise<JaiSessionStartResult> => {
    let spawnError: Error | null = null;
    protocolBroken = false;
    pendingModel = false;
    const d = factory({
      command: o.command,
      args: o.args,
      cwd: o.cwd,
      env: o.env,
      onEvent: (e) => {
        if (driver === d) onEvent(d, e);
      },
      onPermission: (p) => {
        if (driver === d) void approve(d, p);
        else d.permit(p.id, { behavior: "deny", message: "stale" });
      },
      onCancel: (id) => {
        if (driver !== d) return;
        asks.get(id)?.abort();
        denyAsk(d, id, "cancelled");
      },
      onFatal: (f) => {
        if (driver === d) onFatal(f);
      },
      onUsage: (r) => {
        if (driver === d && !stopping) o.onUsage?.(r);
      },
      onProtocolError: (code) => {
        if (driver !== d) return;
        protocolBroken = true;
        log(`jai-session: 実行子の出力を読めない ${code}`);
        if (!launching) void fail("protocol_error", "JAI の子 process の出力を読めませんでした");
      },
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
      },
      log,
    });
    // 子は問いの id を子ごとに p-1 から振り直す。前の子に答えた印を持ち越すと、起こし直した子の同じ id の問いに答えを返せない
    // （前の子への遅れた答えは driver !== d で捨てる）
    denied.clear();
    driver = d;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", code: jaiStartCode("spawn"), message: `start: spawn ${jaiStartText("spawn") ?? ""}` };
    o.onProcess?.(d.pid, sessionId);
    const plan = o.plan();
    for (const n of plan.notices ?? []) pushEvent({ kind: "notice", ...n });
    const r = await d.start(
      { ...plan.options, ...(model ? { model } : {}), cwd: o.cwd, ...(resume ? { resume } : {}) },
      { timeoutMs: o.readyTimeoutMs ?? DEFAULT_JAI_READY_TIMEOUT_MS },
    );
    if (!r.ok) return { ok: false, reason: "initialize", ...(protocolBroken ? { code: "crashed", message: "start: protocol" } : startError(r)) };
    // 起動の途中で止められていたら、遅れて起きた実行子は自分で止める
    if (stopping) { if (!d.exited) await d.stop(); return { ok: false, reason: "initialize", message: "stopped" }; }
    rememberSessionId(r.sessionId);
    return { ok: true };
  };

  const launch = async (resume: string | null): Promise<JaiSessionStartResult> => {
    launching = true;
    try {
      return await launchInner(resume);
    } finally {
      launching = false;
    }
  };

  async function fail(code: string, text: string, runCode: RunErrorCode = "crashed"): Promise<void> {
    if (stopping || state === "failed" || state === "stopped") return;
    dropRun("error", code);
    pushEvent({ kind: "notice", level: "error", code, text });
    const d = driver;
    driver = null;
    o.onStopped?.();
    setState("failed");
    o.onFail?.(code, text, runCode);
    if (d && !d.exited) await d.stop();
  }

  const onExit = async (e: JaiSdkExit) => {
    // 起動の途中の終了は、起動の待ち（start）が失敗として返す
    if (launching) return;
    if (stopping || state === "stopped" || state === "failed") return;
    log(`jai-session: process exited unexpectedly code=${e.code} signal=${e.signal}`);
    const willRestart = !protocolBroken && restarts < maxRestarts && !!sessionId;
    o.onChildExit?.({ code: e.code, signal: e.signal, protocolBroken, willRestart });
    if (protocolBroken) return fail("protocol_error", "JAI の子 process の出力を読めませんでした");
    if (!willRestart) return fail("process_exited", "JAI の子 process が止まりました");
    dropRun("error", "process_exited");
    restarts++;
    setState("starting");
    pushEvent({ kind: "divider", reason: "restart", attempt: restarts });
    o.onRunning?.();
    o.onRestart?.({ attempt: restarts, sessionId });
    normalizer.nextEpoch();
    // 記録の無い会話（1 回も run が始まっていない）は続けられないので、新しく始める。
    // 発言を送った後は、run の始まりの知らせの前に記録が出来ている事が在るので、先に続きを試す
    let r = await launch(recorded || userSeq > 0 ? sessionId : null);
    if (!r.ok && !recorded && r.code === "session_missing" && !stopping) r = await launch(null);
    if (stopping) return;
    if (!r.ok) return fail("restart_failed", "JAI の子 process の起こし直しに失敗しました");
    setState("ready");
  };

  const live = (): JaiSdkDriver | null => (driver && (state === "ready" || state === "busy") ? driver : null);

  return {
    async start() {
      if (started || stopping) return { ok: false, reason: "state" };
      started = true;
      o.onRunning?.();
      const r = await launch(o.resumeSessionId ?? null);
      if (stopping) return { ok: false, reason: "state" };
      if (!r.ok) {
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", r.message ? `JAI の起動に失敗しました（${r.message}）` : "JAI の起動に失敗しました", r.code);
        return r;
      }
      setState("ready");
      return { ok: true };
    },
    send(body, user, onOutcome) {
      const d = driver;
      if (!d || !d.writable || !sessionId || (state !== "ready" && state !== "busy")) return false;
      const wasReady = state === "ready";
      const id = `${inputPrefix}${++userSeq}`;
      if (!d.input(id, body)) return false;
      inputs.set(id, onOutcome ?? (() => {}));
      pushEvent({
        kind: "user_message",
        text: user.text,
        ...(user.attachments && user.attachments.length > 0 ? { attachments: user.attachments } : {}),
        from: user.from,
        queued: state === "busy",
      });
      if (wasReady) {
        setState("busy");
        turnWait = setTimeout(() => {
          if (driver !== d || !turnWait) return;
          turnStarted(false, "timeout");
          settleInput(id, { ok: false, why: "timeout" });
          pushEvent({ kind: "notice", level: "warn", code: "turn_start_timeout", text: "JAI が発言を受けた合図を返しませんでした" });
          if (state === "busy") setState("ready");
        }, o.turnStartTimeoutMs ?? DEFAULT_JAI_TURN_START_TIMEOUT_MS);
      }
      return true;
    },
    async interrupt() {
      const d = driver;
      if (!d || state !== "busy") return false;
      // 閉じるのは、今の時点で開いている問いだけ（答えを待つ間に始まった次の run の問いは閉じない）
      const open = [...asks.keys()];
      // 先に子へ interrupt を送る（書くのはこの呼び出しの中。子が待ちを消し、道具は interrupted で閉じる。
      // 先に deny を返すと、子は問いを denied で閉じて run を普通に終える）
      const answered = d.interrupt();
      // 画面の問いは、interrupt の答えを待たずに閉じる（子が答えない時も、最大 30 秒開いたままにしない）。子への deny は止めておく
      for (const id of open) {
        held.set(id, d);
        asks.get(id)?.abort();
      }
      try {
        return (await answered).ok;
      } finally {
        // interrupt の後で、未回答の問いへ明示の deny を返す（子が待ちを消していなければ、これで閉じる。済みの答えは上書きしない）
        for (const id of open) {
          if (held.get(id) === d) held.delete(id);
          denyAsk(d, id, "cancelled");
        }
      }
    },
    async setModel(m) {
      model = m;
      const d = live();
      if (d && state === "busy") pendingModel = true;
      else if (d && !(await applyModel(d))) return false;
      return true;
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      const d = driver;
      dropRun("interrupted");
      if (d && !d.exited) await d.stop();
      driver = null;
      o.onStopped?.();
      setState("stopped");
    },
    notice: (level, code, text) => pushEvent({ kind: "notice", level, code, text }),
    get state() {
      return state;
    },
    get sessionId() {
      return sessionId;
    },
    get pid() {
      return driver?.pid;
    },
    get restarts() {
      return restarts;
    },
  };
}
