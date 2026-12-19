/**
 * JAI の会話の supervisor。口は ConversationSupervisor（claude・codex と同じ）で、橋（driver.ts = jai-host）を束ねる。契約は jai-agent-sdk の docs/contract-ipc.md。
 *   起動: guard.claim → (preflight) → 橋の起動 → hello（版の確かめ）→ start（mode stream。答えの sessionId が会話の id）→ 最初の発言。
 *   発言: input（delivery next）を送る。待機中なら busy にし、run.started を「渡った」とする（来なければ時間切れで戻す）。run 中の発言は queued。
 *   状態: run.started で busy、run の結果（completed / failed / cancelled / limitReached）で ready。
 *   道具: 実行は橋の側。permission.request を askBroker に問い、allow（updatedInput も渡す）/ deny を返す。broker が無い・取り消しは deny（fail closed）。
 *   model: configure は run 中だと busy で断られるので、run 中の切り替えは覚えておき、run の終わりに送る。
 *   許可の方式: 橋に口が無い（setPermissionMode は unsupported。start にも載せない）。
 *   MCP: 橋が起こせるのは stdio（command）の定義だけ。それ以外は付けず、名前を notice に出す。
 *        橋は `${VAR}` を展開しないので、args・env の参照は橋の env で展開してから渡す（参照先が無い server は付けず、名前を notice に出す）。
 *   落ちた時: 予期しない終了は start { resume } で 1 回だけ起こし直す（divider restart）。2 回目は failed。橋の出力を読めない時は起こし直さず failed。
 *   過去の会話の取り込みは無い（契約に履歴を返す口が無い）。会話の本文・橋の stderr は log に出さない。
 */
import { isDeepStrictEqual } from "node:util";
import type { AskBroker } from "../../conversation/ask-broker.js";
import { withPathText, type UserAttachment } from "../../conversation/attachment-input.js";
import type { BufferBudget } from "../../conversation/buffer-budget.js";
import type { ControlResult } from "../../conversation/control-channel.js";
import type { ConversationHub } from "../../conversation/conversation-hub.js";
import type { ConversationSupervisor, SupervisorStartResult, SupervisorState } from "../../conversation/conversation-supervisor.js";
import type { NormalizedOutput } from "../../conversation/normalize.js";
import type { GuardClaim, ProcessGuard } from "../../conversation/process-guard.js";
import type { ClientRef, ConversationEventBody } from "../../conversation/types.js";
import { expandEnvRefs } from "../../mcp-server-def.js";
import { startJaiBridge, type JaiBridgeDriver, type JaiBridgeDriverOptions, type JaiBridgeExit, type JaiRequestResult } from "./driver.js";
import { createJaiNormalizer, type JaiNormalizer } from "./normalizer.js";
import { JAI_DEFAULT_AGENT_ID } from "./options.js";
import type { JaiHello, JaiHostEvent, JaiHostRequest, JaiPermissionParams } from "./protocol.js";

export const DEFAULT_JAI_READY_TIMEOUT_MS = 30_000;
export const DEFAULT_JAI_TURN_START_TIMEOUT_MS = 30_000;

/** start の config に載せる物（cwd と resume は supervisor が入れる）。 */
export interface JaiStartParams {
  /** JAI の agent の id（start の config.agent）。無ければ JAI_DEFAULT_AGENT_ID。今の起動の組み立ては入れない（拡張の余地）。 */
  agent?: string;
  model?: string;
  /** Studio の project。今の起動の組み立ては入れない（利用者の key で話す）。API の key の都合で要る時のために型だけ残す。 */
  project?: string;
  /** start の config.systemPrompt。 */
  instructions?: string;
  /** MCP の定義。橋へ渡るのは stdio（command）の物だけ。 */
  mcp?: Record<string, unknown>;
}

export interface JaiConversationSupervisorOptions {
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  bridgePath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prefixArgs?: string[];
  extraArgs?: string[];
  start?: JaiStartParams;
  /** 続きにする JAI の会話の id（起動時）。 */
  resumeSessionId?: string;
  firstMessage?: { text: string; from?: ClientRef };
  /** 最初の発言の結末（run.started が来た = true。来る前に止まった・落ちた・時間切れ = false）。 */
  onFirstMessage?: (sent: boolean) => void;
  askBroker?: AskBroker;
  /** 道具の許可の方式（center の permissionMode。既定は auto）。JAI_AUTO_ALLOW_MODES の物は broker に問わず許す。無い・他の値は broker に問う。 */
  permissionMode?: string;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onStateChange?: (state: SupervisorState, prev: SupervisorState) => void;
  onTurnStart?: (ok: boolean) => void;
  onSessionId?: (id: string, prev: string | null) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  helloTimeoutMs?: number;
  /** start の答えを待つ時間。 */
  readyTimeoutMs?: number;
  turnStartTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: JaiBridgeDriverOptions) => JaiBridgeDriver;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface JaiConversationSupervisor extends ConversationSupervisor {
  /** 橋の hello の答え（起動の後）。 */
  readonly host: JaiHello | null;
}

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrRec = (v: unknown): v is Record<string, string> => isRec(v) && Object.values(v).every((x) => typeof x === "string");
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** start のエラーのうち、橋の文を画面に出す code（設定の値を写し得る invalidConfig などは code だけ）。 */
const SHOWN_CODES: ReadonlySet<string> = new Set(["internal", "resumeFailed", "version"]);
const RUN_ENDS: ReadonlySet<string> = new Set(["run.completed", "run.failed", "run.cancelled", "run.limitReached"]);
/** 道具の許可を broker に問わずに許す permissionMode。橋は許可を常に問う（ask 固定）ので、auto は center の側で答える。 */
export const JAI_AUTO_ALLOW_MODES: ReadonlySet<string> = new Set(["auto", "bypassPermissions"]);

type StdioMcp = { command: string; args?: string[]; env?: Record<string, string> };

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;
/** `${VAR}`（default なし）のうち、env に無い物が在るか。 */
const missingRef = (v: string, env: Record<string, string | undefined>): boolean => [...v.matchAll(ENV_REF)].some((m) => m[2] === undefined && env[m[1] ?? ""] === undefined);

/**
 * MCP の定義を、橋が起こせる物（stdio）と付けられない物の名前に分ける。
 * 橋は `${VAR}` を展開しないので、args・env の参照は env（橋に渡す環境変数）で展開する。参照先が無い物は unresolved（空にして渡さない）。
 */
export function jaiStdioMcp(
  mcp: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = {},
): { servers: Record<string, StdioMcp>; dropped: string[]; unresolved: string[] } {
  const servers: Record<string, StdioMcp> = {};
  const dropped: string[] = [];
  const unresolved: string[] = [];
  for (const [name, def] of Object.entries(mcp ?? {})) {
    if (!isRec(def) || typeof def.command !== "string" || def.command === "") {
      dropped.push(name);
      continue;
    }
    const args = isStrArr(def.args) ? def.args : undefined;
    const vars = isStrRec(def.env) ? def.env : undefined;
    if ([...(args ?? []), ...Object.values(vars ?? {})].some((v) => missingRef(v, env))) {
      unresolved.push(name);
      continue;
    }
    servers[name] = {
      command: def.command,
      ...(args ? { args: args.map((a) => expandEnvRefs(a, env)) } : {}),
      ...(vars ? { env: Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, expandEnvRefs(v, env)])) } : {}),
    };
  }
  return { servers, dropped, unresolved };
}

const startError = (r: Extract<JaiRequestResult, { ok: false }>): string => {
  if (r.kind !== "error") return `start: ${r.kind}`;
  const code = r.code ?? "error";
  return `start: ${code}${r.message && SHOWN_CODES.has(code) ? ` ${r.message.slice(0, 200)}` : ""}`;
};

export function createJaiConversationSupervisor(o: JaiConversationSupervisorOptions): JaiConversationSupervisor {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const maxRestarts = o.maxRestarts ?? 1;
  const factory = o.driverFactory ?? startJaiBridge;
  const autoAllow = JAI_AUTO_ALLOW_MODES.has(o.permissionMode ?? "");
  let state: SupervisorState = "starting";
  let started = false;
  let sessionId: string | null = o.resumeSessionId ?? null;
  let claim: GuardClaim | null = null;
  let driver: JaiBridgeDriver | null = null;
  let normalizer: JaiNormalizer = createJaiNormalizer({ now, sessionId: sessionId ?? "" });
  let host: JaiHello | null = null;
  let stopping = false;
  let launching = false;
  let protocolBroken = false;
  let restarts = 0;
  let model = o.start?.model;
  /** run 中に替えた model を、まだ橋へ送っていない。 */
  let pendingModel = false;
  let mcpWarned = false;
  let askSeq = 0;
  let userSeq = 0;
  let inputLocked = true;
  let firstDone = !o.firstMessage;
  /** 待機中に送った発言の run.started の待ち。 */
  let turnWait: NodeJS.Timeout | null = null;
  /** 開いている許可の問い（鍵は橋の request の frame の id）。 */
  const asks = new Map<string, AbortController>();
  const gateAbort = new AbortController();
  o.askBroker?.bindSessionId(() => sessionId ?? "");

  const first = (sent: boolean) => {
    if (firstDone) return;
    firstDone = true;
    try {
      o.onFirstMessage?.(sent);
    } catch (e) {
      log(`jai-supervisor: 最初の発言の受け手で例外 (${o.session}) ${e instanceof Error ? e.name : "error"}`);
    }
  };

  const setState = (next: SupervisorState) => {
    if (next === state) return;
    const prev = state;
    state = next;
    if (next === "busy" || (next === "ready" && !o.firstMessage) || next === "stopped" || next === "failed") inputLocked = false;
    if (next === "stopped" || next === "failed") first(false);
    o.onStateChange?.(next, prev);
  };

  const pushEvent = (body: ConversationEventBody) => {
    o.hub.push(o.session, { type: "event", event: { ...body, at: now(), sessionId: sessionId ?? "" } } as NormalizedOutput);
  };

  const rememberSessionId = (id: string) => {
    if (!id || id === sessionId) return;
    const prev = sessionId;
    sessionId = id;
    normalizer = createJaiNormalizer({ now, sessionId: id });
    claim?.attach(driver?.pid ?? 0, id);
    o.onSessionId?.(id, prev);
  };

  const turnStarted = (ok: boolean) => {
    if (!turnWait) return;
    clearTimeout(turnWait);
    turnWait = null;
    o.onTurnStart?.(ok);
    first(ok);
  };

  const abortAsks = () => {
    for (const a of [...asks.values()]) a.abort();
    asks.clear();
  };

  /** 今の橋との間で開いている物を全部閉じる（終了・失敗・停止）。 */
  const dropRun = (result: "error" | "interrupted", reason?: string) => {
    abortAsks();
    o.askBroker?.cancelAll();
    turnStarted(false);
    const open = normalizer.closeOpen(true);
    if (open.length) o.hub.push(o.session, open);
    if (state === "busy") pushEvent({ kind: "turn_end", result, ...(reason ? { reason } : {}) });
  };

  const approve = async (d: JaiBridgeDriver, frameId: string, p: JaiPermissionParams) => {
    const input = isRec(p.args) ? p.args : {};
    const call = normalizer.toolCall(p.callId, p.toolName, input);
    if (call.length) o.hub.push(o.session, call);
    // 答えには approvalId と generation を返す（橋は一致しない答えを捨てる）
    const answer = (body: Record<string, unknown>) => {
      if (driver === d && !d.exited) d.respond(frameId, { approvalId: p.approvalId, generation: p.generation, ...body });
    };
    const deny = (message: string) => answer({ behavior: "deny", message });
    // auto: broker に問わず許す（道具の呼び出しは上で会話に出している）
    if (autoAllow) return answer({ behavior: "allow" });
    if (!o.askBroker) return deny("no ask broker");
    const ac = new AbortController();
    asks.set(frameId, ac);
    let r: { ok: boolean; response?: unknown };
    try {
      r = await o.askBroker.onCanUseTool({
        requestId: `jai-${++askSeq}-${p.callId}`,
        subtype: "can_use_tool",
        request: { subtype: "can_use_tool", tool_name: p.toolName, input },
        signal: ac.signal,
      });
    } catch {
      r = { ok: false };
    } finally {
      if (asks.get(frameId) === ac) asks.delete(frameId);
    }
    // 取り消された問いにも答えは 1 回返す（契約 4 章。run が終わっていれば橋が捨てる）
    if (ac.signal.aborted || !r.ok) return deny("cancelled");
    const resp = isRec(r.response) ? r.response : {};
    if (resp.behavior === "allow") {
      // broker は通常の承認でも元の input を updatedInput に入れる。
      // core は updatedInput が在るだけで引数変更として拒むため、同値なら省略する。
      // 実際の変更は省略せず渡す（未対応の core に元の引数を実行させない）。
      const changed = isRec(resp.updatedInput) && !isDeepStrictEqual(resp.updatedInput, input);
      return answer({ behavior: "allow", ...(changed ? { updatedInput: resp.updatedInput } : {}) });
    }
    deny(typeof resp.message === "string" && resp.message ? resp.message : "denied");
  };

  /** 覚えている model を橋へ送る。送れた・後で送る = true。 */
  const applyModel = async (d: JaiBridgeDriver): Promise<boolean> => {
    pendingModel = false;
    const r = await d.request("configure", { change: { type: "model", model: model ?? null } });
    if (r.ok) return true;
    if (r.kind === "error" && r.code === "busy") {
      pendingModel = true;
      return true;
    }
    return false;
  };

  const onEvent = (d: JaiBridgeDriver, e: JaiHostEvent) => {
    // 会話の id は start の答えで受けている
    if (e.type === "query.ready") return;
    if (e.type === "query.closed") {
      log(`jai-supervisor: query.closed (${o.session}) ${e.reason.slice(0, 32)}`);
      return;
    }
    if (e.type === "run.started") {
      turnStarted(true);
      if (state === "ready") setState("busy");
    }
    const out = normalizer.push(e);
    if (out.length) o.hub.push(o.session, out);
    if (RUN_ENDS.has(e.type)) {
      turnStarted(false);
      abortAsks();
      if (state === "busy") setState("ready");
      if (pendingModel && driver === d) void applyModel(d);
    }
  };

  const onRequest = (d: JaiBridgeDriver, r: JaiHostRequest) => {
    if (r.method === "permission.request") {
      void approve(d, r.id, r.params);
      return;
    }
    asks.get(r.target)?.abort();
    d.respond(r.id, {});
  };

  const launchInner = async (resume: string | null): Promise<SupervisorStartResult> => {
    let spawnError: Error | null = null;
    protocolBroken = false;
    pendingModel = false;
    const d = factory({
      bridgePath: o.bridgePath,
      cwd: o.cwd,
      env: o.env,
      prefixArgs: o.prefixArgs,
      extraArgs: o.extraArgs,
      onEvent: (e) => {
        if (driver === d) onEvent(d, e);
      },
      onRequest: (r) => {
        if (driver === d) onRequest(d, r);
        else d.respondError(r.id, "internal", "stale");
      },
      onUnknownType: (t) => log(`jai-supervisor: 知らない type を読み飛ばした (${o.session}) ${t}`),
      onInvalid: (t) => {
        if (driver === d) pushEvent({ kind: "notice", level: "warn", code: "jai_invalid_message", text: `JAI の橋の frame の形が違う: ${t ?? "type なし"}` });
      },
      onProtocolError: (code) => {
        if (driver !== d) return;
        protocolBroken = true;
        log(`jai-supervisor: 橋の出力を読めない (${o.session}) ${code}`);
        if (!launching) void fail("protocol_error", "JAI の橋の出力を読めませんでした");
      },
      onExit: (e) => {
        if (driver === d) void onExit(e);
      },
      onError: (e) => {
        spawnError = e;
      },
      log,
    });
    driver = d;
    if (d.pid === undefined || spawnError) return { ok: false, reason: "spawn", message: (spawnError as Error | null)?.message };
    claim!.attach(d.pid, sessionId);
    const hello = await d.hello(o.helloTimeoutMs ? { timeoutMs: o.helloTimeoutMs } : undefined);
    if (!hello.ok) {
      const what = hello.kind === "unsupported_protocol" ? `unsupported protocol${hello.protocol !== undefined ? `: ${hello.protocol}` : ""}` : `hello: ${hello.code ?? hello.kind}`;
      return { ok: false, reason: "initialize", message: what };
    }
    host = hello.hello;
    // agent は固定（指定が無ければ既定の id）。橋の start は config.agent を省けない
    const agent = o.start?.agent || JAI_DEFAULT_AGENT_ID;
    const { servers, dropped, unresolved } = jaiStdioMcp(o.start?.mcp, o.env);
    const warn = !mcpWarned && (dropped.length > 0 || unresolved.length > 0);
    if (warn) mcpWarned = true;
    if (warn && unresolved.length > 0) {
      pushEvent({ kind: "notice", level: "warn", code: "jai_mcp_env_missing", text: `JAI に付けなかった MCP（参照する環境変数が無い）: ${unresolved.join(", ").slice(0, 256)}` });
    }
    if (warn && dropped.length > 0) {
      pushEvent({ kind: "notice", level: "warn", code: "jai_mcp_unsupported", text: `JAI に付けられない MCP（stdio 以外）: ${dropped.join(", ").slice(0, 256)}` });
    }
    const r = await d.request(
      "start",
      {
        mode: "stream",
        config: {
          agent,
          ...(model ? { model } : {}),
          ...(o.start?.instructions ? { systemPrompt: o.start.instructions } : {}),
          ...(o.start?.project ? { project: o.start.project } : {}),
          cwd: o.cwd,
          builtinTools: true,
          mcpServers: servers,
          subagents: {},
        },
        ...(resume ? { resume } : {}),
        appTools: [],
        // 許可の問いは常に受ける（auto の時は approve がその場で許し、broker が無い時は拒む）
        hasCanUseTool: true,
      },
      { timeoutMs: o.readyTimeoutMs ?? DEFAULT_JAI_READY_TIMEOUT_MS },
    );
    if (!r.ok) return { ok: false, reason: "initialize", message: protocolBroken ? "start: protocol" : startError(r) };
    const sid = r.result.sessionId;
    if (typeof sid !== "string" || sid === "") return { ok: false, reason: "initialize", message: "start: sessionId なし" };
    rememberSessionId(sid);
    return { ok: true };
  };

  const launch = async (resume: string | null): Promise<SupervisorStartResult> => {
    launching = true;
    try {
      return await launchInner(resume);
    } finally {
      launching = false;
    }
  };

  async function fail(code: string, text: string): Promise<void> {
    if (stopping || state === "failed" || state === "stopped") return;
    dropRun("error", code);
    pushEvent({ kind: "notice", level: "error", code, text });
    const d = driver;
    driver = null;
    claim?.release();
    claim = null;
    o.budget.setState(o.session, "stopped");
    setState("failed");
    if (d && !d.exited) await d.stop();
  }

  const onExit = async (e: JaiBridgeExit) => {
    // 起動の途中の終了は、起動の待ち（hello・start）が失敗として返す
    if (launching) return;
    if (stopping || state === "stopped" || state === "failed") return;
    log(`jai-supervisor: process exited unexpectedly (${o.session}) code=${e.code} signal=${e.signal}`);
    if (protocolBroken) return fail("protocol_error", "JAI の橋の出力を読めませんでした");
    if (restarts >= maxRestarts || !sessionId) return fail("process_exited", "JAI の橋の process が止まりました");
    dropRun("error", "process_exited");
    restarts++;
    setState("starting");
    pushEvent({ kind: "divider", reason: "restart" });
    o.budget.setState(o.session, "running");
    o.onRestart?.({ attempt: restarts, sessionId });
    normalizer.nextEpoch();
    const r = await launch(sessionId);
    if (stopping) return;
    if (!r.ok) return fail("restart_failed", "JAI の橋の起こし直しに失敗しました");
    setState("ready");
  };

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    const d = driver;
    if (!d || !d.writable || !sessionId || (state !== "ready" && state !== "busy")) return false;
    // 契約に添付の口が無いので、path を文に足す
    const body = withPathText(text, attachments.map((a) => a.path));
    const wasReady = state === "ready";
    void d.request("input", { id: `u-${++userSeq}`, text: body, delivery: "next" }).then((r) => {
      if (r.ok || driver !== d || r.kind === "exited") return;
      pushEvent({ kind: "notice", level: "warn", code: "jai_input_rejected", text: `JAI が発言を受け付けませんでした: ${(r.code ?? r.kind).slice(0, 64)}` });
      if (wasReady && turnWait) {
        turnStarted(false);
        if (state === "busy") setState("ready");
      }
    });
    pushEvent({ kind: "user_message", text, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}), from, queued: state === "busy" });
    if (wasReady) {
      setState("busy");
      turnWait = setTimeout(() => {
        if (driver !== d || !turnWait) return;
        turnStarted(false);
        pushEvent({ kind: "notice", level: "warn", code: "turn_start_timeout", text: "JAI が発言を受けた合図を返しませんでした" });
        if (state === "busy") setState("ready");
      }, o.turnStartTimeoutMs ?? DEFAULT_JAI_TURN_START_TIMEOUT_MS);
    }
    return true;
  };

  const live = (): JaiBridgeDriver | null => (driver && (state === "ready" || state === "busy") ? driver : null);

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const c = o.guard.claim(o.session);
      if (!c.ok) {
        setState("stopped");
        return { ok: false, reason: c.reason };
      }
      claim = c;
      o.budget.setState(o.session, "running");
      if (o.preflight) {
        const g = await o.preflight(gateAbort.signal);
        if (stopping) return { ok: false, reason: "state" };
        if (!g.ok) {
          claim?.release();
          claim = null;
          o.budget.setState(o.session, "stopped");
          setState("stopped");
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      const r = await launch(o.resumeSessionId ?? null);
      if (stopping) return { ok: false, reason: "state" };
      if (!r.ok) {
        await fail(r.reason === "spawn" ? "spawn_failed" : "initialize_failed", r.message ? `JAI の起動に失敗しました（${r.message}）` : "JAI の起動に失敗しました");
        return r;
      }
      setState("ready");
      if (o.firstMessage && !sendUser(o.firstMessage.text, o.firstMessage.from ?? CENTER)) {
        first(false);
        inputLocked = false;
      }
      return { ok: true };
    },
    send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    async interrupt(): Promise<ControlResult> {
      const d = driver;
      if (!d || state !== "busy") return { ok: false, kind: "not_sent", subtype: "interrupt" };
      const r = await d.request("interrupt", {});
      return r.ok ? { ok: true, response: {} } : { ok: false, kind: "not_sent", subtype: "interrupt" };
    },
    async setModel(m): Promise<ControlResult> {
      model = m;
      const d = live();
      if (d && state === "busy") pendingModel = true;
      else if (d && !(await applyModel(d))) return { ok: false, kind: "not_sent", subtype: "set_model" };
      return { ok: true, response: { model: m } };
    },
    async setPermissionMode(mode): Promise<ControlResult> {
      return { ok: false, kind: "unsupported", subtype: "set_permission_mode", message: `unsupported: ${mode}` };
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      gateAbort.abort();
      const d = driver;
      dropRun("interrupted");
      if (d && !d.exited) await d.stop();
      driver = null;
      claim?.release();
      claim = null;
      o.budget.setState(o.session, "stopped");
      setState("stopped");
    },
    get state() {
      return state;
    },
    get sessionId() {
      return sessionId;
    },
    capabilities: null,
    get pid() {
      return driver?.pid;
    },
    get restarts() {
      return restarts;
    },
    get inputLocked() {
      return inputLocked;
    },
    get host() {
      return host;
    },
  };
}
