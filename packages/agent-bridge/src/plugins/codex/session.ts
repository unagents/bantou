/**
 * codex の対話の session（app-server の process・thread・turn・起こし直し）。hub・保存・画面の状態は持たない。
 *   持つ物: app-server の起動・initialize・thread/start（resume）・turn/start・turn/steer・turn/interrupt・通知の正規化・
 *           許可の問い → 1 つの関数（`hooks.ask`）への変換と返事・取り消し・app-server が落ちた時の 1 回の起こし直し・状態（busy / ready）。
 *   持たない物（center か呼び手）: hub・ask-broker・添付の保存・process-guard・session の一覧と保存・状態の表示。呼び手は `hooks` で受ける。
 * 会話の本文は log に出さない。
 */
import { fallbackReply, RPC_INVALID_REQUEST, startCodexAppServer, type CodexAppServerDriver, type CodexAppServerDriverOptions, type CodexAppServerExit, type RpcResult, type ServerRequestHandler } from "./app-server-driver.js";
import type { AskForApproval, JsonRpcNotification, SandboxMode, ThreadStartParams, UserInput } from "./app-server-types.js";
import { PERMISSION_MODE_TO_CODEX } from "./launch.js";
import { askReplyToCodex, codexRequestToAsk, createCodexNormalizer, isOtherThread, isOwnOnly, LEGACY_APPROVAL_METHODS, type AskReply, type CodexAskContent, type CodexNormalizer, type NormalizedOutput } from "./normalize.js";

export type CodexSessionState = "starting" | "ready" | "busy" | "stopped" | "failed";
export type CodexStartResult = { ok: true } | { ok: false; reason: "spawn" | "initialize" | "state"; message?: string; phase?: "initialize" | "thread"; rpcKind?: string; rpcError?: { code: number; message: string; data?: unknown } };
export type CodexControlResult = { ok: true; response: unknown } | { ok: false; kind: "error" | "not_sent"; subtype: string; message?: string };

/**
 * turn/start の sandboxPolicy（generate-ts 0.177.4 の SandboxPolicy の全 field）。
 * workspace-write の writableRoots は session の参照フォルダ（TUI の `--add-dir` と同じく書ける dir を足す）。他の mode では足さない。
 */
export const sandboxPolicyOf = (mode: SandboxMode, writableRoots: readonly string[] = [], networkAccess = false): unknown =>
  mode === "read-only"
    ? { type: "readOnly", networkAccess: false }
    : mode === "danger-full-access"
      ? { type: "dangerFullAccess" }
      : { type: "workspaceWrite", writableRoots: [...writableRoots], networkAccess, excludeTmpdirEnvVar: false, excludeSlashTmp: false };

/** 許可の問い（app-server の request を ask の形にした物）。signal は app-server が問いを取り消した時（process の終了を含む）に abort される。 */
export type CodexAskRequest = { requestId: string; method: string; ask: CodexAskContent; signal: AbortSignal };

export type CodexSessionHooks = {
  /** 正規化した出力（hub に入れる物）。 */
  onOutputs(outs: NormalizedOutput[]): void;
  onState?(state: CodexSessionState, prev: CodexSessionState): void;
  /** 成否の決まっていない発言の、待つ要（mustWait）が変わったかもしれない（turn の始まり・終わり、返事、待つ上限） */
  onTurn?(): void;
  /** thread の id が決まった（pid は子の pid）。guard の attach 用 */
  onThread?(id: string, prev: string | null, pid: number | undefined): void;
  /** 子を起こした（initialize の前）。guard の attach 用 */
  onSpawn?(pid: number, threadId: string | null): void;
  /** thread/resume の答えを取り込む（保留した通知を流す前に呼ぶ。例外は log して続ける） */
  onResumed?(thread: unknown, threadId: string): void | Promise<void>;
  /** turn/start の結果（ok = codex が turn を受けた） */
  onTurnStart?(ok: boolean): void;
  /** 1 回の起こし直しを始める（state は starting の後） */
  onRestart?(info: { attempt: number; sessionId: string | null }): void;
  /** session の notice（steer_failed・turn_start_failed・失敗の通知 等） */
  onNotice(level: "warn" | "error", code: string, text: string): void;
  /** 終わる時（失敗・stop）。子を止めた後、state を変える前に呼ぶ。guard の release 等 */
  onClosed?(why: "failed" | "stopped"): void;
  /** 許可の問い。undefined を返す = 取り消し。無ければ許可の問いは断る。 */
  ask?(req: CodexAskRequest): Promise<AskReply | undefined>;
  /** 問いを全部取り消す（process の終了・stop） */
  onCancelAsks?(): void;
  log?(msg: string): void;
};

export type CodexSessionOptions = {
  codexPath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  extraArgs?: string[];
  /** thread/start（resume）に足す物（model・approvalPolicy・sandbox 等） */
  thread?: Omit<ThreadStartParams, "cwd">;
  /** 書ける root に足す dir。sandbox が workspace-write の時だけ thread/start・turn/start に載せる */
  writableRoots?: readonly string[];
  workspaceWriteNetworkAccess?: boolean;
  /** 続きにする thread id（起動時） */
  resumeThreadId?: string;
  initializeTimeoutMs?: number;
  defaultTimeoutMs?: number;
  closeGraceMs?: number;
  killGraceMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: CodexAppServerDriverOptions) => CodexAppServerDriver;
  clientInfo?: { name: string; version: string };
  now?: () => number;
  /** 子の stdout の 1 行ごと（host の log 用） */
  onRawLine?: (line: string) => void;
};

/** 発言の行き先の結果。turn/start の成功 = accepted、turn 中の turn/steer の成功 = accepted + queued。 */
export type CodexSendOutcome = { ok: true } | { ok: false; message: string };
/** 発言を出した所（turn/start・turn/steer を書いた所）ですぐ返る。成否は outcome。 */
export type CodexSendIssued = {
  queued: boolean;
  threadId: string;
  /** 今の出し方。turn/steer（追加の発言）か turn/start か（断られて送り直すと start に替わる） */
  readonly how: "steer" | "start";
  /** 相手の turn の id。turn/start は、答えか turn/started の知らせで分かるまで null */
  readonly turn: string | null;
  /** 断られたら送り直す物か（turn/steer で、後から中断を頼まれていない） */
  readonly resendable: boolean;
  outcome: Promise<CodexSendOutcome>;
};
/**
 * 終わった turn への追加の発言の返事を、後の発言・送り直しが待つ上限（turn が終わってから）。相手が答えない時に、後の発言を止めない為。
 * 過ぎた後に「はっきりした断り」が来た発言は、順が後になっても 1 回だけ送り直す。受けた・届いたか分からない物は送り直さない。
 */
export const STEER_REPLY_GRACE_MS = 2000;

export interface CodexSession {
  start(): Promise<CodexStartResult>;
  /** 発言を送れる状態か（driver が在り、thread が決まり、ready か busy） */
  canSend(): boolean;
  /** idle なら turn/start、turn 中なら turn/steer。送れなければ false */
  send(input: UserInput[]): boolean;
  /** send と同じ動きで、turn/start・turn/steer の成否を返す。送れる状態でなければ null（状態は呼んだ時に同期で変わる） */
  sendTurn(input: UserInput[]): CodexSendIssued | null;
  interrupt(): Promise<CodexControlResult>;
  setModel(model: string): Promise<CodexControlResult>;
  setPermissionMode(mode: string): Promise<CodexControlResult>;
  stop(): Promise<void>;
  readonly state: CodexSessionState;
  readonly stopping: boolean;
  readonly sessionId: string | null;
  readonly pid: number | undefined;
  readonly restarts: number;
  readonly turnId: string | null;
  /** 今の状態の変化は、こちらの発言（送り直しを含む）が起こした物か。false で busy になれば、相手が自分で始めた turn */
  readonly ownStart: boolean;
  /** 後の発言が、この発言の返事を待つ要が在るか（送り直しの順を守る為）。待つ物が変わった時は hooks.onTurn で知らせる */
  mustWait(i: CodexSendIssued): boolean;
  /** 成否の決まっていない追加の発言を、この後で断られても送り直さない事にする（中断の後に、前に頼んだ発言を新しい turn で走らせない） */
  dropResends(): void;
}

/** 失敗の知らせに添える理由（答えの種類だけの語を、そのまま画面へ出さない） */
const failureReason = (r: { message?: string; rpcKind?: string }): string | undefined =>
  r.rpcKind === "timeout" ? "codex の答えが時間内に来ない" : r.rpcKind === "exited" ? "codex が途中で終わった" : r.message;
/** 相手の返事の失敗を、知らせの文にする */
const replyReason = (r: { kind: string; error?: { message: string } }): string => failureReason({ message: r.error?.message, rpcKind: r.kind }) || "codex へ送れなかった";
/** 断られた追加の発言を送り直さなかった理由（利用者に出る文） */
const RESEND_INTERRUPTED_TEXT = "中断したので、追加の発言は送りませんでした";
const RESEND_STOPPED_TEXT = "codex が止まったので、追加の発言は送りませんでした";
const withReason = (text: string, reason: string | undefined): string => (reason ? `${text}（${reason}）` : text);

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createCodexSession(o: CodexSessionOptions, hooks: CodexSessionHooks): CodexSession {
  const log = hooks.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startCodexAppServer;
  let state: CodexSessionState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeThreadId ?? null;
  let driver: CodexAppServerDriver | null = null;
  let normalizer: CodexNormalizer = createCodexNormalizer({ now, sessionId: sessionId ?? "" });
  let stopping = false;
  let restarts = 0;
  let turnId: string | null = null;
  let model: string | undefined = typeof o.thread?.model === "string" ? o.thread.model : undefined;
  let perm: { approvalPolicy: AskForApproval; sandbox: SandboxMode } | undefined;
  let askSeq = 0;
  /** spawn の error（bun は起こせなくても pid を返し、error を後から知らせる）。起動の失敗は start の結果が伝える */
  let spawnFailed = false;
  const roots = [...(o.writableRoots ?? [])];
  /** thread/start（resume）: sandbox が workspace-write（未指定は codex の既定に任せ足さない）なら config の sandbox_workspace_write.writable_roots に足す。 */
  const withWritableRoots = <P extends ThreadStartParams>(p: P): P => {
    if (!roots.length || p.sandbox !== "workspace-write") return p;
    const config = isRec(p.config) ? p.config : {};
    const sww = isRec(config.sandbox_workspace_write) ? config.sandbox_workspace_write : {};
    const prev = Array.isArray(sww.writable_roots) ? (sww.writable_roots as unknown[]).filter((x): x is string => typeof x === "string") : [];
    return { ...p, config: { ...config, sandbox_workspace_write: { ...sww, writable_roots: [...new Set([...prev, ...roots])] } } };
  };

  const setState = (next: CodexSessionState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    hooks.onState?.(next, prev);
  };

  const rememberSessionId = (id: unknown) => {
    if (typeof id !== "string" || !id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    normalizer = createCodexNormalizer({ now, sessionId: id });
    hooks.onThread?.(id, prev, driver?.pid);
  };

  /** 発言への当てはめの済んだ turn（答えか、始まりの知らせで分かった物）と、終わった turn。同じ id の知らせが後から来ても、当て直さない */
  const known = new Set<string>();
  const ended = new Set<string>();
  /** 始まりの知らせが来た turn と、こちらの turn/start の答えで id が分かった turn（答えだけの turn は、まだ始まっていないかもしれない） */
  const begun = new Set<string>();
  const answered = new Set<string>();
  const remember = (set: Set<string>, id: string) => {
    set.add(id);
    if (set.size > 200) set.delete(set.values().next().value!); // 遅れて来る知らせの分だけ覚える
  };
  const endTurn = (id: string) => {
    remember(ended, id);
    turnOver(id);
  };
  /** 今の turn か（id の分からない turn/start の答えを待つ間は、終わっていない turn を今の物と見る） */
  const isCurrent = (id: string) => id === turnId || (turnId === null && state === "busy" && !ended.has(id));
  /**
   * turn/start の答えで id が分かったが、まだ今の turn にしていない turn（seq = turn/start を出した順）。
   * 同時に出した turn/start は出した順に始まるので、先に出した turn/start の id が分からない間は、後の答えの id を今の turn にしない
   * （まだ始まっていない turn へ中断・追加の発言を向けない）。
   */
  let unstarted: { seq: number; id: string }[] = [];
  /** 答えを待つ turn/start（id がまだ分からない）。失敗に決まった物は seq を外すので、一覧から外れる前（finally の前）でも入れない */
  const awaiting = (x: Send) => x.how === "start" && x.turn === null && x.seq !== undefined;
  /** 今の turn の id が無い作業中に、答えで分かった id のうち先に出した物を今の turn にする */
  const adopt = () => {
    unstarted = unstarted.filter((x) => !ended.has(x.id) && !begun.has(x.id)); // 始まった turn は、始まりの知らせが今の turn にする
    if (state !== "busy" || turnId !== null || !unstarted.length) return;
    const next = unstarted.reduce((a, b) => (b.seq < a.seq ? b : a));
    if (sends.some((x) => awaiting(x) && x.seq! < next.seq)) return;
    unstarted = unstarted.filter((x) => x !== next);
    turnId = next.id;
  };

  const onNotification = (n: JsonRpcNotification) => {
    if (isOwnOnly(n.method) && isOtherThread(n.params, sessionId)) return; // 子の turn を、親の turn と取り違えない
    const p = isRec(n.params) ? n.params : {};
    const named = isRec(p.turn) && typeof p.turn.id === "string" ? p.turn.id : null;
    if (n.method === "turn/started") {
      if (named && ended.has(named)) return; // 終わった turn の知らせが遅れて来た
      let mine = false;
      if (named) {
        // 始まった今の turn だけを終わりにする。答えで id が分かっただけの turn（同時に出した turn/start の後の方）は、この後に始まる
        if (turnId && turnId !== named && begun.has(turnId)) endTurn(turnId);
        remember(begun, named);
        turnId = named;
        if (!known.has(named)) {
          // 答えを待たずに、始まった turn の id が分かった。id のまだ分からない turn/start のうち、先に出した物の turn
          const first = sends.reduce<Send | undefined>((a, s) => (awaiting(s) && (!a || s.seq! < a.seq!) ? s : a), undefined);
          if (first) {
            first.turn = named;
            mine = true;
          }
          remember(known, named);
        }
      }
      if (state === "ready") {
        // 答えで id が分かっていた turn か、答えを待つ turn/start に当てた turn が、前の turn の後に始まった = こちらの発言の turn（相手が自分で始めた物でない）
        ownStart = named !== null && (answered.has(named) || mine);
        setState("busy");
        ownStart = false;
      }
    }
    if (n.method === "turn/completed" && named !== null && !isCurrent(named)) {
      // 今の turn でない turn の終わり（次の turn が始まった後に遅れて来た・2 度目に来た・知らない turn）。
      // 今の turn を終わりにせず、host にも turn_end を出さない（host は turn_end で道具の枠を閉じる）
      endTurn(named);
      settleSends();
      return;
    }
    const out = normalizer.push({ method: n.method, params: n.params });
    if (out.length) hooks.onOutputs(out);
    if (n.method === "turn/completed") {
      const over = named ?? turnId;
      if (over) endTurn(over);
      turnId = null;
      if (state === "busy") setState("ready");
    }
    if (n.method === "turn/started" || n.method === "turn/completed") settleSends();
  };

  const onServerRequest: ServerRequestHandler = async (req) => {
    if (LEGACY_APPROVAL_METHODS.has(req.method)) return { result: askReplyToCodex(req.method, undefined) };
    const ask = codexRequestToAsk(req.method, req.params);
    if (!ask || !hooks.ask) return fallbackReply(req.method, ask ? "no ask broker" : `unsupported: ${req.method}`);
    const reply = await hooks.ask({ requestId: `codex-${++askSeq}-${String(req.id)}`, method: req.method, ask, signal: req.signal });
    return { result: askReplyToCodex(req.method, reply, req.params) };
  };

  /**
   * thread/resume の答えを取り込むまでの知らせ。codex 0.174.0 は答えより先に知らせ（deprecationNotice 等）を出すので、そのまま流すと
   * 「hub が空」でなくなり、前の会話の取り込みが飛ばされる。取り込んだ後（失敗した時も）に、来た順で流す。
   */
  let held: JsonRpcNotification[] | null = null;
  const releaseHeld = (): void => {
    const list = held;
    held = null;
    for (const n of list ?? []) onNotification(n);
  };
  const launch = async (resume: string | null): Promise<CodexStartResult> => {
    held = resume ? [] : null;
    try {
      return await launchOnce(resume);
    } finally {
      releaseHeld();
    }
  };
  const launchOnce = async (resume: string | null): Promise<CodexStartResult> => {
    turnId = null;
    known.clear();
    ended.clear();
    begun.clear();
    answered.clear();
    unstarted = [];
    let spawnError: Error | null = null;
    const d = factory({
      codexPath: o.codexPath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      extraArgs: o.extraArgs,
      defaultTimeoutMs: o.defaultTimeoutMs,
      closeGraceMs: o.closeGraceMs,
      killGraceMs: o.killGraceMs,
      onNotification: (n) => {
        if (driver !== d) return;
        if (held) held.push(n);
        else onNotification(n);
      },
      onServerRequest,
      onRawLine: o.onRawLine,
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
        spawnFailed = true;
      },
      log,
    });
    driver = d;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error | null)?.message };
    hooks.onSpawn?.(d.pid, sessionId);
    const init = await d.initialize({ clientInfo: o.clientInfo ?? { name: "bantou", version: "0" } }, o.initializeTimeoutMs ? { timeoutMs: o.initializeTimeoutMs } : undefined);
    if (!init.ok && spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error).message };
    if (!init.ok) return { ok: false, reason: "initialize", message: init.error?.message ?? init.kind, phase: "initialize", rpcKind: init.kind, rpcError: init.error };
    const params = withWritableRoots({ ...(o.thread ?? {}), cwd: o.cwd });
    const t: RpcResult<{ thread?: { id?: string; turns?: unknown } }> = resume ? await d.threadResume({ ...params, threadId: resume }) : await d.threadStart(params);
    if (!t.ok) return { ok: false, reason: "initialize", message: t.error?.message ?? t.kind, phase: "thread", rpcKind: t.kind, rpcError: t.error };
    rememberSessionId(t.result.thread?.id);
    if (resume) {
      try {
        await hooks.onResumed?.(t.result.thread, sessionId ?? resume);
      } catch (e) {
        log(`codex の前の会話の取り込みに失敗: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ok: true };
  };

  // ---- 成否の決まっていない発言 ----
  type Send = {
    d: CodexAppServerDriver; tid: string; input: UserInput[]; how: "steer" | "start"; turn: string | null;
    /** turn/start を出した順の番号（出した時に付ける） */
    seq?: number;
    /** asked = 返事を待っている、refused = 断られて送り直しを待っている、again = 送り直した */
    at: "asked" | "refused" | "again";
    /** 出した時の、中断を頼まれた回数。後で中断を頼まれた発言は送り直さない */
    cut: number;
    /** 送り直す（null = 送り直さない。理由の文） */
    resend?: (why: string | null) => void;
  };
  /** 出した順 */
  let sends: Send[] = [];
  let interrupts = 0;
  /** 終わった turn → 返事を待つ上限が過ぎたか */
  const overTurns = new Map<string, { passed: boolean; timer: ReturnType<typeof setTimeout> }>();
  const turnOver = (turn: string) => {
    if (overTurns.has(turn) || !sends.some((s) => s.how === "steer" && s.turn === turn)) return;
    const o = { passed: false, timer: setTimeout(() => { o.passed = true; settleSends(); }, STEER_REPLY_GRACE_MS) };
    overTurns.set(turn, o);
  };
  const resendable = (s: Send) => s.how === "steer" && s.cut === interrupts;
  const gracePassed = (turn: string | null) => turn !== null && overTurns.get(turn)?.passed === true;
  /** 断られた発言を、頼まれた順に送り直す。先の発言の返事は、上限まで待つ。起こし直しの間は、済むまで待つ（断られた物は届いていないので、新しい process へ送ってよい） */
  const settleSends = () => {
    for (const s of [...sends]) {
      if (s.at === "asked" && resendable(s) && !gracePassed(s.turn)) break;
      if (s.at !== "refused") continue;
      const cut = s.cut !== interrupts;
      if (!cut && state === "starting") continue;
      s.at = "again";
      s.resend!(cut ? RESEND_INTERRUPTED_TEXT : !driver || stopping || (state !== "ready" && state !== "busy") ? RESEND_STOPPED_TEXT : null);
    }
    // 使い終わった turn の timer を残さない
    for (const [turn, o] of overTurns) if (!sends.some((s) => s.turn === turn && s.how === "steer")) { clearTimeout(o.timer); overTurns.delete(turn); }
    hooks.onTurn?.();
  };
  const dropResends = () => {
    interrupts++;
    settleSends();
  };
  const dropSends = () => {
    for (const o of overTurns.values()) clearTimeout(o.timer);
    overTurns.clear();
    for (const s of sends) if (s.at === "refused") { s.at = "again"; s.resend!(RESEND_STOPPED_TEXT); }
  };

  const fail = async (code: string, text: string) => {
    dropSends();
    hooks.onNotice("error", code, text);
    const d = driver;
    driver = null;
    if (d && !d.exited) await d.stop();
    hooks.onClosed?.("failed");
    setState("failed");
  };

  const onExit = async (e: CodexAppServerExit) => {
    hooks.onCancelAsks?.();
    turnId = null;
    if (stopping || state === "stopped" || state === "failed" || spawnFailed) return dropSends();
    log(`codex-session: process exited unexpectedly code=${e.code} signal=${e.signal}`);
    if (restarts >= maxRestarts || !sessionId) {
      driver = null;
      await fail("process_exited", "codex の process が止まりました");
      return;
    }
    restarts++;
    setState("starting");
    hooks.onRestart?.({ attempt: restarts, sessionId });
    const r = await launch(sessionId);
    if (stopping) return;
    if (!r.ok) {
      await fail("restart_failed", withReason("codex の起こし直しに失敗しました", failureReason(r)));
      return;
    }
    setState("ready");
    settleSends(); // 断られて送り直しを待っていた発言を、後の発言より先に送る
  };

  const track = (s: Send, outcome: Promise<CodexSendOutcome>): CodexSendIssued => {
    const done = () => { sends = sends.filter((x) => x !== s); settleSends(); };
    return { queued: s.how === "steer", threadId: s.tid, get how() { return s.how; }, get turn() { return s.turn; }, get resendable() { return resendable(s); }, outcome: outcome.finally(done) };
  };
  const sendTurn = (input: UserInput[]): CodexSendIssued | null => {
    const d = driver;
    const tid = sessionId;
    if (!d || !tid || (state !== "ready" && state !== "busy")) return null;
    const steer = state === "busy" && turnId !== null;
    const s: Send = { d, tid, input, how: steer ? "steer" : "start", turn: steer ? turnId : null, at: "asked", cut: interrupts };
    sends.push(s);
    return track(s, steer ? steerTurn(s) : startTurn(s));
  };
  const steerTurn = async (s: Send): Promise<CodexSendOutcome> => {
    const r = await s.d.turnSteer({ threadId: s.tid, input: s.input, expectedTurnId: s.turn! });
    if (r.ok) return { ok: true };
    // turn が終わった直後の追加の発言: app-server が「はっきり断った」（JSON-RPC の error の応答）時だけ、1 回だけ turn/start で送り直す。
    // 時間切れ・切断・書けなかった（届いたか分からない）時は送り直さない（二重に送らない）。断りの文は見ず、code と型だけで決める。
    if (r.kind !== "error" || r.error?.code !== RPC_INVALID_REQUEST) {
      if (driver === s.d && !stopping) hooks.onNotice("warn", "steer_failed", replyReason(r));
      return { ok: false, message: r.error?.message ?? r.kind };
    }
    const go = await new Promise<{ sent: Promise<CodexSendOutcome> } | { why: string }>((resolve) => {
      s.resend = (why) => {
        // 知らせは、送り直すかが決まった所で 1 件だけ出す（止めた時は出さない）
        if (!stopping) hooks.onNotice("warn", "steer_failed", why ?? replyReason(r));
        if (why !== null) return resolve({ why });
        s.d = driver!; // 起こし直した後は、新しい process
        s.tid = sessionId!;
        s.how = "start";
        s.turn = null;
        resolve({ sent: startTurn(s) });
      };
      s.at = "refused";
      turnOver(s.turn!); // 断られた = その turn はもう無い（終わりの知らせが後から来る事が在る）
      settleSends();
    });
    return "why" in go ? { ok: false, message: go.why } : go.sent;
  };
  /** turn/start を出している所か、答えで id が分かっていた turn の始まりの所（この間に busy になるのは、相手が自分で始めた turn ではない） */
  let ownStart = false;
  let starts = 0;
  const startTurn = (s: Send): Promise<CodexSendOutcome> => {
    // 待機から出す turn/start: 答えで id が分かったが始まらなかった turn（codex が前の turn に混ぜた・中断で捨てた等）を、この turn と取り違えない
    if (state === "ready") unstarted = [];
    s.seq = ++starts;
    ownStart = true;
    setState("busy");
    ownStart = false;
    return s.d
      .turnStart({
        threadId: s.tid,
        input: s.input,
        ...(model ? { model } : {}),
        ...(perm ? { approvalPolicy: perm.approvalPolicy, sandboxPolicy: sandboxPolicyOf(perm.sandbox, roots, o.workspaceWriteNetworkAccess === true) } : {}),
      })
      .then((r): CodexSendOutcome => {
        if (driver !== s.d || stopping) return { ok: false, message: "app-server が止まりました" }; // 止めた為に答えが来ないのは、失敗として知らせない
        hooks.onTurnStart?.(r.ok);
        if (r.ok) {
          const id = r.result.turn?.id;
          if (typeof id === "string") {
            s.turn = id; // 知らせから当てた id と違えば、答えの方が正しい
            remember(known, id);
            remember(answered, id);
            // 答えより先に終わった turn を、今の turn に戻さない。先に出した turn/start の id が分かるまで、今の turn にしない
            if (!ended.has(id) && !begun.has(id)) unstarted.push({ seq: s.seq!, id });
            adopt();
          }
          return { ok: true };
        }
        hooks.onNotice("error", "turn_start_failed", replyReason(r));
        // 先に出した turn/start が失敗した。後の答えで分かった turn が、今の turn になる。
        // 後の答えが同じ流れで続けて来る（この発言が一覧から外れる前に、後の答えの adopt が走る）時にも塞がない様に、答えを待つ物から外す
        s.seq = undefined;
        adopt();
        // 動いている turn か、答えを待つほかの turn/start が在れば、待機に戻さない
        if (state === "busy" && turnId === null && !sends.some(awaiting)) setState("ready");
        return { ok: false, message: r.error?.message ?? r.kind };
      });
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const r = await launch(o.resumeThreadId ?? null);
      if (stopping) return { ok: false, reason: "state" };
      if (!r.ok) {
        const message = failureReason(r);
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", withReason("codex の起動に失敗しました", message));
        return { ...r, message };
      }
      setState("ready");
      return { ok: true };
    },
    canSend() {
      return !!driver && !!sessionId && (state === "ready" || state === "busy");
    },
    send(input) {
      return sendTurn(input) !== null;
    },
    sendTurn,
    mustWait(i) {
      if (i.turn === null) return true; // turn/start の答えも始まりの知らせもまだ。追加の発言の相手が決まらない
      if (state === "busy" && i.turn === turnId) return false; // 今の turn への発言。出した順が届く順になる
      return i.resendable && !gracePassed(i.turn); // 終わった turn への追加。断られて送り直すかもしれないので、上限まで待つ（turn/start は動いた = 届いている）
    },
    dropResends,
    async interrupt() {
      const d = driver;
      if (!d || !sessionId || !turnId) return { ok: false, kind: "not_sent", subtype: "interrupt" };
      const asked = d.turnInterrupt({ threadId: sessionId, turnId });
      dropResends();
      const r = await asked;
      return r.ok ? { ok: true, response: r.result } : { ok: false, kind: "error", subtype: "interrupt", message: r.error?.message ?? r.kind };
    },
    async setModel(m) {
      model = m;
      return { ok: true, response: { model: m, appliesTo: "next turn/start" } };
    },
    async setPermissionMode(mode) {
      const p = PERMISSION_MODE_TO_CODEX[mode];
      if (!p) return { ok: false, kind: "error", subtype: "set_permission_mode", message: `unsupported: ${mode}` };
      perm = p;
      return { ok: true, response: { mode, ...p, appliesTo: "next turn/start" } };
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      dropSends();
      const d = driver;
      hooks.onCancelAsks?.();
      if (d && !d.exited) await d.stop();
      driver = null;
      turnId = null;
      hooks.onClosed?.("stopped");
      setState("stopped");
    },
    get state() {
      return state;
    },
    get stopping() {
      return stopping;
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
    get turnId() {
      return turnId;
    },
    get ownStart() {
      return ownStart;
    },
  };
}
