/**
 * JAI の会話の supervisor。口は ConversationSupervisor（claude・codex と同じ）で、JAI の会話の子 process（sdk-driver.ts → session-child.ts）を束ねる。
 * 子の中で jai-tui の SDK（@jai-tools/agent-sdk）が動く。橋の frame・hello・版の確かめは SDK の中に在り、center は持たない（SDK の版が上がればそれに従う）。
 *   起動: guard.claim → (preflight) → 子の起動 → start（SDK の Options。query.ready の sessionId が会話の id）→ 最初の発言。
 *   発言: input を送る。待機中なら busy にし、run.started を「渡った」とする（来なければ時間切れで戻す）。run 中の発言は queued。
 *   状態: run.started で busy、run の結果（completed / failed / cancelled / limitReached）で ready。
 *   道具: 実行は SDK の側。許可の問い（canUseTool）を askBroker に問い、allow（updatedInput も渡す）/ deny を返す。broker が無い・取り消しは deny（fail closed）。
 *         permissionMode が auto・bypassPermissions の時は broker に問わず許す。
 *   model: run 中の切り替えが busy で断られたら覚えておき、run の終わりに送る。
 *   許可の方式: SDK に口が無い（setPermissionMode は unsupported）。
 *   MCP: SDK 0.2.0 が起こせる stdio（command）と Streamable HTTP（url・headers）の定義を渡す。sse・未知の type・形が不正な物は付けず、名前を notice に出す。
 *        `${VAR}` の参照（stdio の args・env、http の url・headers）は子の env で展開してから渡す（参照先が無い server は付けず、名前を notice に出す）。
 *        展開した値は start の frame（子の stdin）にだけ載り、log・notice には名前しか出さない。
 *   落ちた時: 予期しない終了は resume で 1 回だけ起こし直す（divider restart）。2 回目は failed。子の出力を読めない時は起こし直さず failed。
 *   過去の会話の取り込みは無い（SDK に履歴を返す口が無い）。会話の本文・子の stderr は log に出さない。
 */
import { JAI_AUTO_ALLOW_MODES } from "@agent-hand/bantou-agent-bridge/plugins/jai";
import type { AskBroker } from "../../conversation/ask-broker.js";
import { withPathText, type UserAttachment } from "../../conversation/attachment-input.js";
import type { BufferBudget } from "../../conversation/buffer-budget.js";
import type { ConversationHub } from "../../conversation/conversation-hub.js";
import type { ControlResult, ConversationSupervisor, SupervisorStartResult, SupervisorState } from "../../conversation/conversation-supervisor.js";
import type { NormalizedOutput } from "../../conversation/normalize.js";
import type { GuardClaim, ProcessGuard } from "../../conversation/process-guard.js";
import type { ClientRef, ConversationEventBody } from "../../conversation/types.js";
import { expandEnvRefs } from "../../mcp-server-def.js";
import { JAI_DEFAULT_AGENT_ID } from "./options.js";
import { createJaiSession, DEFAULT_JAI_READY_TIMEOUT_MS, DEFAULT_JAI_TURN_START_TIMEOUT_MS, type JaiApprovalAnswer, type JaiSession } from "@agent-hand/bantou-agent-bridge/plugins/jai/session";
import type { JaiUsageReport } from "@agent-hand/bantou-agent-bridge/plugins/jai-usage";
import type { JaiSdkDriver, JaiSdkDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/jai";

export { DEFAULT_JAI_READY_TIMEOUT_MS, DEFAULT_JAI_TURN_START_TIMEOUT_MS };

/** start に載せる物（cwd と resume は supervisor が入れる）。 */
export interface JaiStartParams {
  /** JAI の agent の id（SDK の Options.agent）。無ければ JAI_DEFAULT_AGENT_ID。今の起動の組み立ては入れない（拡張の余地）。 */
  agent?: string;
  model?: string;
  /** Studio の project。明示指定が無い新規会話では、子 process が jai-tui の保存済み project を補う。再開時は SDK の保存済み会話に従う。 */
  project?: string;
  /** SDK の Options.systemPrompt。 */
  instructions?: string;
  /** MCP の定義。SDK へ渡るのは stdio（command）と Streamable HTTP（url）の物。 */
  mcp?: Record<string, unknown>;
}

export interface JaiConversationSupervisorOptions {
  session: string;
  guard: ProcessGuard;
  hub: ConversationHub;
  budget: BufferBudget;
  /** 子を起こす実行 file と引数（center 自身 + `jai-session`。test では node + 偽の script）。 */
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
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
  /** 使用量の知らせ（実行子が取った物をそのまま渡す。ここでは取らない・hub に入れない）。 */
  onUsage?: (r: JaiUsageReport) => void;
  onRestart?: (info: { attempt: number; sessionId: string | null }) => void;
  /** start（query.ready）を待つ時間。 */
  readyTimeoutMs?: number;
  turnStartTimeoutMs?: number;
  maxRestarts?: number;
  driverFactory?: (o: JaiSdkDriverOptions) => JaiSdkDriver;
  now?: () => number;
  log?: (msg: string) => void;
}

export type JaiConversationSupervisor = ConversationSupervisor;

const CENTER: ClientRef = { kind: "center" };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrRec = (v: unknown): v is Record<string, string> => isRec(v) && Object.values(v).every((x) => typeof x === "string");
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** 道具の許可を broker に問わずに許す permissionMode（定数は plugin に 1 つ。SDK は許可を常に問うので、auto は center の側で答える）。 */
export { JAI_AUTO_ALLOW_MODES } from "@agent-hand/bantou-agent-bridge/plugins/jai";

type StdioMcp = { command: string; args?: string[]; env?: Record<string, string> };
type HttpMcp = { type: "http"; url: string; headers?: Record<string, string> };
/** SDK 0.2.0 の Options.mcpServers に渡す 1 件（stdio か Streamable HTTP）。 */
export type JaiMcpDef = StdioMcp | HttpMcp;

const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;
/** `${VAR}`（default なし）のうち、env に無い物が在るか。 */
const missingRef = (v: string, env: Record<string, string | undefined>): boolean => [...v.matchAll(ENV_REF)].some((m) => m[2] === undefined && env[m[1] ?? ""] === undefined);

/** http の url・headers の展開。SDK 0.2.0 の host と同じ読み方（空の値は無い扱いで、default が在ればそれ）。参照先が無ければ null。 */
const expandHttp = (v: string, env: Record<string, string | undefined>): string | null => {
  let missing = false;
  const out = v.replace(ENV_REF, (_m, name: string, def: string | undefined) => {
    const x = env[name];
    if (x !== undefined && x !== "") return x;
    if (def !== undefined) return def.slice(2);
    missing = true;
    return "";
  });
  return missing ? null : out;
};

const HTTP_TYPES: readonly string[] = ["http", "streamable-http", "streamableHttp"];
/** transport の決め方は SDK 0.2.0（jai-io の mcp_config.rs の resolve）と同じ。sse・未知の type・command も url も無い物は null。 */
const transportOf = (def: Record<string, unknown>): "stdio" | "http" | null => {
  const raw = def.type;
  if (raw !== undefined && typeof raw !== "string") return null;
  const t = (raw ?? "").trim();
  if (t === "") return typeof def.command === "string" ? "stdio" : typeof def.url === "string" ? "http" : null;
  if (t === "stdio") return "stdio";
  return HTTP_TYPES.includes(t) ? "http" : null;
};

/**
 * MCP の定義を、SDK が起こせる物（stdio・Streamable HTTP）と付けられない物の名前に分ける。
 * `${VAR}` の参照は env（子に渡す環境変数）で展開する。参照先が無い物は unresolved（空にして渡さない）。
 * dropped = sse・未知の type・形が不正（command / url が無い、headers が文字列の値の object でない、url が http(s) でない）。値は返す名前に含めない。
 */
export function jaiMcpServers(
  mcp: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = {},
): { servers: Record<string, JaiMcpDef>; dropped: string[]; unresolved: string[] } {
  const servers: Record<string, JaiMcpDef> = {};
  const dropped: string[] = [];
  const unresolved: string[] = [];
  for (const [name, def] of Object.entries(mcp ?? {})) {
    const kind = isRec(def) ? transportOf(def) : null;
    if (!isRec(def) || kind === null) {
      dropped.push(name);
      continue;
    }
    if (kind === "stdio") {
      if (typeof def.command !== "string" || def.command.trim() === "") {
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
      continue;
    }
    // http: headers の形が違う物は、認証を落として繋がないように server ごと付けない
    const headers = def.headers === undefined ? undefined : isStrRec(def.headers) ? def.headers : null;
    if (typeof def.url !== "string" || def.url.trim() === "" || headers === null) {
      dropped.push(name);
      continue;
    }
    const url = expandHttp(def.url.trim(), env);
    const expanded = Object.entries(headers ?? {}).map(([k, v]) => [k, expandHttp(v, env)] as const);
    if (url === null || expanded.some(([, v]) => v === null)) {
      unresolved.push(name);
      continue;
    }
    if (!(url.startsWith("http://") || url.startsWith("https://"))) {
      dropped.push(name);
      continue;
    }
    servers[name] = { type: "http", url, ...(headers ? { headers: Object.fromEntries(expanded.map(([k, v]) => [k, v ?? ""])) } : {}) };
  }
  return { servers, dropped, unresolved };
}


export function createJaiConversationSupervisor(o: JaiConversationSupervisorOptions): JaiConversationSupervisor {
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const autoAllow = JAI_AUTO_ALLOW_MODES.has(o.permissionMode ?? "");
  let started = false;
  let claim: GuardClaim | null = null;
  let session: JaiSession | null = null;
  let stopping = false;
  let inputLocked = true;
  let firstDone = !o.firstMessage;
  let mcpWarned = false;
  let state: SupervisorState = "starting";
  let model = o.start?.model;
  const gateAbort = new AbortController();
  o.askBroker?.bindSessionId(() => session?.sessionId ?? o.resumeSessionId ?? "");

  const first = (sent: boolean) => {
    if (firstDone) return;
    firstDone = true;
    try {
      o.onFirstMessage?.(sent);
    } catch (e) {
      log(`jai-supervisor: 最初の発言の受け手で例外 (${o.session}) ${e instanceof Error ? e.name : "error"}`);
    }
  };

  /** 許可の問い。auto は broker に問わず許す。broker が無い・取り消し・失敗は deny（fail closed）。 */
  const decide = async (ask: { askId: string; toolUseId: string; toolName: string; input: Record<string, unknown> }, signal: AbortSignal): Promise<JaiApprovalAnswer> => {
    if (autoAllow) return { decision: "allow" };
    if (!o.askBroker) return { decision: "deny", reason: "no ask broker" };
    let r: { ok: boolean; response?: unknown };
    try {
      r = await o.askBroker.onCanUseTool({
        requestId: ask.askId,
        subtype: "can_use_tool",
        request: { subtype: "can_use_tool", tool_name: ask.toolName, input: ask.input },
        signal,
      });
    } catch {
      r = { ok: false };
    }
    if (signal.aborted || !r.ok) return { decision: "deny", reason: "cancelled" };
    const resp = isRec(r.response) ? r.response : {};
    if (resp.behavior === "allow") return { decision: "allow", ...(isRec(resp.updatedInput) ? { updatedInput: resp.updatedInput } : {}) };
    return { decision: "deny", reason: typeof resp.message === "string" && resp.message ? resp.message : "denied" };
  };

  const plan = () => {
    // agent は固定（指定が無ければ既定の id）。SDK の Options は agent を省けない
    const agent = o.start?.agent || JAI_DEFAULT_AGENT_ID;
    const { servers, dropped, unresolved } = jaiMcpServers(o.start?.mcp, o.env);
    const warn = !mcpWarned && (dropped.length > 0 || unresolved.length > 0);
    if (warn) mcpWarned = true;
    const notices: { level: "warn"; code: string; text: string }[] = [];
    if (warn && unresolved.length > 0) {
      notices.push({ level: "warn", code: "jai_mcp_env_missing", text: `JAI に付けなかった MCP（参照する環境変数が無い）: ${unresolved.join(", ").slice(0, 256)}` });
    }
    if (warn && dropped.length > 0) {
      notices.push({ level: "warn", code: "jai_mcp_unsupported", text: `JAI に付けられない MCP（stdio・http 以外、または形が不正）: ${dropped.join(", ").slice(0, 256)}` });
    }
    return {
      options: {
        agent,
        ...(o.start?.instructions ? { systemPrompt: o.start.instructions } : {}),
        ...(o.start?.project ? { project: o.start.project } : {}),
        builtinTools: true,
        mcpServers: servers,
        subagents: {},
        // 明示の auto の時だけ SDK の mode auto を渡す（bypassPermissions は decide の allow のまま）
        ...(o.permissionMode === "auto" ? { mode: "auto" as const } : {}),
      },
      notices,
    };
  };

  const makeSession = (): JaiSession =>
    createJaiSession({
      command: o.command,
      args: o.args,
      cwd: o.cwd,
      env: o.env,
      plan,
      model,
      resumeSessionId: o.resumeSessionId,
      emit: (out) => o.hub.push(o.session, out),
      decide,
      onAsksCancelled: () => o.askBroker?.cancelAll(),
      onProcess: (pid, id) => claim?.attach(pid, id),
      onRunning: () => o.budget.setState(o.session, "running"),
      onStopped: () => {
        claim?.release();
        claim = null;
        o.budget.setState(o.session, "stopped");
      },
      onStateChange: (next, prev) => {
        state = next;
        if (next === "busy" || (next === "ready" && !o.firstMessage) || next === "stopped" || next === "failed") inputLocked = false;
        if (next === "stopped" || next === "failed") first(false);
        o.onStateChange?.(next, prev);
      },
      onTurnStart: (ok) => {
        o.onTurnStart?.(ok);
        first(ok);
      },
      onSessionId: o.onSessionId,
      onUsage: o.onUsage,
      onRestart: o.onRestart,
      readyTimeoutMs: o.readyTimeoutMs,
      turnStartTimeoutMs: o.turnStartTimeoutMs,
      maxRestarts: o.maxRestarts,
      driverFactory: o.driverFactory,
      now,
      log: (m) => log(`${m} (${o.session})`),
    });

  const sendUser = (text: string, from: ClientRef, attachments: readonly UserAttachment[] = []): boolean => {
    if (!session) return false;
    // SDK に添付の口が無いので、path を文に足す
    const body = withPathText(text, attachments.map((a) => a.path));
    return session.send(body, { text, from, ...(attachments.length > 0 ? { attachments: attachments.map((a) => ({ ...a.ref })) } : {}) });
  };

  return {
    async start() {
      if (started) return { ok: false, reason: "state" };
      started = true;
      const c = o.guard.claim(o.session);
      if (!c.ok) {
        state = "stopped";
        inputLocked = false;
        first(false);
        o.onStateChange?.("stopped", "starting");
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
          state = "stopped";
          inputLocked = false;
          first(false);
          o.onStateChange?.("stopped", "starting");
          return { ok: false, reason: "gate", message: g.reason };
        }
      }
      session = makeSession();
      const r = await session.start();
      if (!r.ok) return r.reason === "state" ? { ok: false, reason: "state" } : { ok: false, reason: r.reason, message: r.message };
      if (o.firstMessage && !sendUser(o.firstMessage.text, o.firstMessage.from ?? CENTER)) {
        first(false);
        inputLocked = false;
      }
      return { ok: true };
    },
    async send(text, from = CENTER, attachments = []) {
      return sendUser(text, from, attachments);
    },
    async interrupt(): Promise<ControlResult> {
      return (await session?.interrupt()) ? { ok: true, response: {} } : { ok: false, kind: "not_sent", subtype: "interrupt" };
    },
    async setModel(m): Promise<ControlResult> {
      model = m;
      if (session && !(await session.setModel(m))) return { ok: false, kind: "not_sent", subtype: "set_model" };
      return { ok: true, response: { model: m } };
    },
    async setPermissionMode(mode): Promise<ControlResult> {
      return { ok: false, kind: "unsupported", subtype: "set_permission_mode", message: `unsupported: ${mode}` };
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      gateAbort.abort();
      if (session) return session.stop();
      claim?.release();
      claim = null;
      o.budget.setState(o.session, "stopped");
      state = "stopped";
      o.onStateChange?.("stopped", "starting");
    },
    get state() {
      return state;
    },
    get sessionId() {
      return session?.sessionId ?? o.resumeSessionId ?? null;
    },
    capabilities: null,
    get pid() {
      return session?.pid;
    },
    get restarts() {
      return session?.restarts ?? 0;
    },
    get inputLocked() {
      return inputLocked;
    },
  };
}
