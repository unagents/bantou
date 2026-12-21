/**
 * codex の会話の記録（`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<時刻>-<id>.jsonl`）の行を読む。file には触らない。
 * 記録の形は codex が安定を約束していない（0.174.0 で確かめた）。知らない行・欠けた項目・壊れた JSON は null にして、投げない。
 * 会話の本文は、最後の応答と、渡した指示の照合にだけ使う。log・保存に出さない。
 */
import type { AgentEvent, ErrorClass, UsageLimit } from "../shared/agent-event.js";

type Obj = Record<string, unknown>;

/** 記録の 1 行から読み取る事。 */
export type RolloutFact =
  | { type: "meta"; id: string; subagent: boolean; /** 裏の command の終わりの行を書く形か（古い形の会話は書かない）。 */ commandEnds: boolean; /** これより前の ordinal は、親の会話の写し。 */ ownFrom: number }
  | { type: "turn-started"; turnId: string | null; windowTokens: number | null }
  | { type: "turn-ended"; turnId: string | null; outcome: "complete" | "aborted" | "error"; lastMessage: string | null; errorKind?: string }
  | { type: "usage"; usedTokens: number | null; windowTokens: number | null; limits: UsageLimit[] }
  | { type: "model"; model: string }
  | { type: "user-message"; text: string; at?: number; past?: boolean }
  /** 計画を出した。この turn の後、codex は「実行するか」の選択を出して待つ。 */
  | { type: "plan" }
  /** model の応答が 1 つ終わった。 */
  | { type: "sampled" }
  /** 裏に回りうる command の呼び出し・その返り・command の終わり。 */
  | { type: "command-called"; callId: string }
  | { type: "call-returned"; callId: string; /** 裏で動き続けている時の番号。 */ running: string | null }
  | { type: "command-ended"; callId: string | null; processId: string | null }
  | { type: "command-sessions"; running: string[]; gone: string[] }
  /** subagent に触れた。starts = turn が始まるはず。 */
  | { type: "subagents"; ids: string[]; starts: boolean };

export interface RolloutLine {
  /** 行の時刻（ms）。読めなければ null。 */
  at: number | null;
  ordinal: number | null;
  fact: RolloutFact | null;
}

const obj = (v: unknown): Obj | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const positive = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** 裏に回りうる道具。`exec` は、この中から command を起こす道具。 */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["exec_command", "exec"]);
const RUNNING_TEXT = /Process running with session ID (\d+)/;

/** `codex_error_info` は、名前だけか、`{ 名前: { http_status_code } }`。`名前` か `名前:401` にする。文（message）は URL などを含むので使わない。 */
function errorKindOf(error: Obj): string {
  const info = error.codex_error_info;
  if (typeof info === "string" && info !== "") return info;
  const entry = Object.entries(obj(info) ?? {})[0];
  if (!entry) return "unknown";
  const code = num(obj(entry[1])?.http_status_code);
  return code === null ? entry[0] : `${entry[0]}:${code}`;
}

/** errorKindOf の名前を、本体が使う種類にする（利用の上限・認証・その他）。知らない名前は other（元の名前は errorKind に残る）。 */
export function errorClassOf(kind: string): ErrorClass {
  const [name, code] = kind.split(":");
  if (name === "usage_limit_exceeded") return "usage-limit";
  if (name === "unauthorized" || name === "auth" || code === "401" || code === "403") return "auth";
  return "other";
}

function limitsOf(v: unknown): UsageLimit[] {
  const r = obj(v);
  if (!r) return [];
  return [r.primary, r.secondary].flatMap((w) => {
    const o = obj(w);
    if (!o) return [];
    const min = positive(o.window_minutes);
    const label = min === null ? "unknown" : min % 1440 === 0 ? `${min / 1440}d` : min % 60 === 0 ? `${min / 60}h` : `${min}m`;
    const resets = positive(o.resets_at);
    return [{ label, usedPercent: num(o.used_percent), resetsAt: resets === null || resets > 8e12 ? null : new Date(resets * 1000).toISOString() }];
  });
}

function itemFact(item: Obj): RolloutFact | null {
  switch (item.type) {
    case "UserMessage": {
      const parts = Array.isArray(item.content) ? item.content : [];
      return { type: "user-message", text: parts.map((c) => (obj(c)?.type === "text" ? (str(obj(c)?.text) ?? "") : "")).join("") };
    }
    case "Plan":
      return { type: "plan" };
    case "CommandExecution":
      return { type: "command-ended", callId: str(item.id), processId: str(item.process_id) };
    case "CollabAgentToolCall":
      if (item.status !== "completed") return null; // 相手が無い時は failed
      return { type: "subagents", ids: strings(item.receiver_thread_ids), starts: item.tool === "spawn_agent" || item.tool === "send_input" };
    case "SubAgentActivity": {
      const id = str(item.agent_thread_id);
      return id ? { type: "subagents", ids: [id], starts: item.kind === "started" } : null;
    }
    default:
      return null;
  }
}

function eventFact(p: Obj): RolloutFact | null {
  switch (p.type) {
    case "task_started":
    case "turn_started":
      return { type: "turn-started", turnId: str(p.turn_id), windowTokens: positive(p.model_context_window) };
    case "task_complete":
    case "turn_complete": {
      const last = typeof p.last_agent_message === "string" && p.last_agent_message.trim() !== "" ? p.last_agent_message : null;
      const error = obj(p.error);
      return { type: "turn-ended", turnId: str(p.turn_id), lastMessage: last, ...(error ? { outcome: "error", errorKind: errorKindOf(error) } : { outcome: "complete" }) };
    }
    case "turn_aborted":
      return { type: "turn-ended", turnId: str(p.turn_id), outcome: "aborted", lastMessage: null };
    case "token_count": {
      const info = obj(p.info);
      const limits = limitsOf(p.rate_limits);
      if (!info && limits.length === 0) return null; // まだ応答が無い
      return { type: "usage", usedTokens: num(obj(info?.last_token_usage)?.total_tokens), windowTokens: positive(info?.model_context_window), limits };
    }
    case "user_message": // 古い形の会話
      return typeof p.message === "string" ? { type: "user-message", text: p.message } : null;
    case "item_completed": {
      const item = obj(p.item);
      return item ? itemFact(item) : null;
    }
    case "sub_agent_activity": // 古い形の会話
      return itemFact({ ...p, type: "SubAgentActivity" });
    default:
      return null;
  }
}

function responseFact(p: Obj): RolloutFact | null {
  const callId = str(p.call_id);
  if (!callId) return null;
  switch (p.type) {
    case "function_call":
    case "custom_tool_call":
      return COMMAND_TOOLS.has(str(p.name) ?? "") ? { type: "command-called", callId } : null;
    case "function_call_output":
    case "custom_tool_call_output": {
      const text = typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? "");
      return { type: "call-returned", callId, running: RUNNING_TEXT.exec(text)?.[1] ?? null };
    }
    default:
      return null;
  }
}

/** world_state は差分（null = 消えた）で来る。状態が書いてある番号だけを読む。 */
function worldFact(p: Obj): RolloutFact | null {
  const sessions = obj(obj(obj(p.state)?.command_sessions)?.sessions);
  if (!sessions) return null;
  const running: string[] = [];
  const gone: string[] = [];
  for (const [id, s] of Object.entries(sessions)) {
    const status = obj(s)?.status;
    if (status === "Running") running.push(id);
    else if (s === null || status === "Exited") gone.push(id);
  }
  return { type: "command-sessions", running, gone };
}

/** 記録の 1 行を読む。純粋。JSON として読めない行は null。読めたが使わない行は fact が null。 */
export function parseRolloutLine(line: string): RolloutLine | null {
  let r: Obj | null;
  try {
    r = obj(JSON.parse(line));
  } catch {
    return null;
  }
  if (!r) return null;
  const t = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
  const out = { at: Number.isNaN(t) ? null : t, ordinal: num(r.ordinal) };
  const p = obj(r.payload);
  if (!p) return { ...out, fact: null };
  const fact = ((): RolloutFact | null => {
    switch (r.type) {
      case "session_meta": {
        const id = str(p.id);
        return id ? { type: "meta", id, subagent: p.thread_source === "subagent" || obj(p.source)?.subagent !== undefined, commandEnds: p.history_mode === "paginated", ownFrom: num(p.subagent_history_start_ordinal) ?? 0 } : null;
      }
      case "event_msg":
        return eventFact(p);
      case "response_item":
        return responseFact(p);
      case "world_state":
        return worldFact(p);
      case "turn_context": {
        const model = str(p.model);
        return model ? { type: "model", model } : null;
      }
      case "token_usage_record":
        return { type: "sampled" };
      default:
        return null;
    }
  })();
  return { ...out, fact };
}

/** 裏の command の台帳。会話をまたいで 1 つ（`/new` の後も、前の会話の command は動き続ける）。 */
export interface CommandLedger {
  apply(thread: string, fact: RolloutFact): void;
  /** 動いている裏の command の数。thread を渡すと、その会話が起こした分だけ。分からない時は null。 */
  count(threads: (id: string) => { turnOpen: boolean; commandEnds: boolean }, thread?: string): number | null;
}

/** 終わった番号を覚えておく数（遅れて届いた「動いている」で戻さないため）。 */
const ENDED_MAX = 512;

export function createCommandLedger(): CommandLedger {
  const running = new Map<string, string>(); // 番号 → 会話
  const ended = new Set<string>();
  const open = new Map<string, string>(); // 返っていない呼び出し → 会話
  const unsure = new Map<string, string>(); // 返ったのに、終わったか裏に回ったか分からない呼び出し → 会話
  const end = (processId: string): void => {
    running.delete(processId);
    ended.add(processId);
    if (ended.size > ENDED_MAX) for (const oldest of ended) return void ended.delete(oldest);
  };
  const move = (from: Map<string, string>, thread: string, to?: Map<string, string>): void => {
    for (const [call, t] of from) {
      if (t !== thread) continue;
      from.delete(call);
      to?.set(call, t);
    }
  };
  return {
    apply(thread, f) {
      switch (f.type) {
        case "command-called":
          open.set(f.callId, thread);
          break;
        case "call-returned":
          if (f.running) {
            ended.delete(f.running);
            running.set(f.running, thread);
          } else if (open.has(f.callId)) unsure.set(f.callId, thread); // 終わりの行が先に来ていない（中断など）
          open.delete(f.callId);
          break;
        case "command-ended":
          if (f.callId) {
            open.delete(f.callId);
            unsure.delete(f.callId);
          }
          if (f.processId) end(f.processId);
          break;
        case "command-sessions":
          for (const id of f.running) if (!ended.has(id)) running.set(id, thread);
          for (const id of f.gone) end(id);
          break;
        case "sampled":
          move(unsure, thread); // 次の応答の前に、codex が動いている command の一覧を書いている
          break;
        case "turn-ended":
          move(open, thread, unsure);
          break;
        default:
          break;
      }
    },
    count(threads, thread) {
      const mine = (t: string): boolean => thread === undefined || t === thread;
      // turn の間は、次の行で決まるので数に入れない
      for (const t of unsure.values()) if (mine(t) && !threads(t).turnOpen) return null;
      let n = 0;
      for (const t of running.values()) {
        if (!mine(t)) continue;
        const s = threads(t);
        if (!s.turnOpen && !s.commandEnds) return null; // 終わりの行を書かない会話は、次の turn まで分からない
        n++;
      }
      return n;
    },
  };
}

/** 1 つの記録 file の読み取りの状態。 */
export interface RolloutThread {
  readonly commandEnds: boolean;
  /** 開いている turn。 */
  readonly turnOpen: boolean;
  /** 最後に turn が始まった時刻。 */
  readonly startedAt: number;
  /** 最後の使用量。 */
  readonly usage: AgentEvent | null;
  /** 1 行を読み、AgentEvent と、会話をまたいで扱う事（台帳・subagent・発言・計画）を返す。 */
  line(line: string, now: number): { events: AgentEvent[]; facts: RolloutFact[] };
  /** file が置き換わった。読み終えた所までは、もう一度出さない。 */
  replaced(): void;
}

/**
 * 記録の行の列 → AgentEvent（turn-started・turn-ended・usage）。file にも時計にも触らない。
 * since より前の行（前の起動・前に開いた時の続き）は、使用量だけを読む。前の process の turn と裏の command は、もう無い。
 */
export function createRolloutThread(since: number): RolloutThread {
  let described = false;
  let commandEnds = false;
  let ownFrom = 0;
  let turn: { id: string | null } | null = null;
  let overtaken: string | null = null;
  let lastEnded: string | null = null;
  let startedAt = 0;
  let lastAt = 0;
  let lastOrdinal = -1;
  const startedIds = new Set<string>(); // 始まった turn / 終わった turn の id（置き換わった file に同じ turn が戻ってきても、もう一度出さない）
  const endedIds = new Set<string>();
  let replayStarted = new Set<string>();
  let replayEnded = new Set<string>();
  let seen: { at: number; ordinal: number } | null = null;
  let model: string | undefined;
  let windowTokens: number | null = null;
  let usage: AgentEvent | null = null;

  return {
    get commandEnds() {
      return commandEnds;
    },
    get turnOpen() {
      return turn !== null;
    },
    get startedAt() {
      return startedAt;
    },
    get usage() {
      return usage;
    },
    replaced() {
      seen = { at: lastAt, ordinal: lastOrdinal };
      replayStarted = new Set(startedIds);
      replayEnded = new Set(endedIds);
    },
    line(text, now) {
      const none = { events: [], facts: [] };
      const r = parseRolloutLine(text);
      if (!r) return none;
      const at = r.at ?? (lastAt || now);
      if (seen && at <= seen.at && (r.ordinal === null || r.ordinal <= seen.ordinal)) return none;
      lastAt = Math.max(lastAt, at);
      if (r.ordinal !== null) lastOrdinal = Math.max(lastOrdinal, r.ordinal);
      const f = r.fact;
      if (!f) return none;
      if (f.type === "meta") {
        if (!described) ({ commandEnds, ownFrom } = f); // 2 つ目からは、写しの元の会話の物
        described = true;
        return none;
      }
      if (r.ordinal !== null && r.ordinal < ownFrom) return none;
      if (f.type === "model") {
        model = f.model;
        return none;
      }
      if (f.type === "usage") {
        windowTokens = f.windowTokens ?? windowTokens;
        const percent = f.usedTokens !== null && windowTokens ? Math.round((f.usedTokens / windowTokens) * 1000) / 10 : null;
        usage = { type: "usage", at, usedTokens: f.usedTokens, windowTokens, percent, ...(model ? { model } : {}), ...(f.limits.length > 0 ? { limits: f.limits } : {}) };
        return { events: [usage], facts: [] };
      }
      if (at < since) return f.type === "user-message" ? { events: [], facts: [{ ...f, at, past: true }] } : none; // 照合のためだけに持つ（作業状態にはしない）
      if (f.type === "turn-started") {
        windowTokens = f.windowTokens ?? windowTokens;
        if (turn && turn.id === f.turnId) return none;
        if (f.turnId !== null && replayStarted.has(f.turnId)) return none; // 置き換わる前に出した turn が、時刻を変えて戻った
        if (f.turnId !== null) startedIds.add(f.turnId);
        overtaken = turn?.id ?? null;
        turn = { id: f.turnId };
        startedAt = at;
        return { events: [{ type: "turn-started", at }], facts: [] };
      }
      if (f.type === "turn-ended") {
        // 同じ終わりをもう一度・後から始まった turn に追い越された turn の終わり
        if (f.turnId !== null && (f.turnId === lastEnded || (f.turnId === overtaken && turn?.id !== f.turnId))) return none;
        if (f.turnId !== null && replayEnded.has(f.turnId)) return none;
        if (f.turnId !== null) endedIds.add(f.turnId);
        lastEnded = f.turnId;
        turn = null;
        return { events: [{ type: "turn-ended", at, outcome: f.outcome, lastMessage: f.lastMessage, ...(f.errorKind !== undefined ? { errorKind: f.errorKind, errorClass: errorClassOf(f.errorKind) } : {}) }], facts: [f] };
      }
      return { events: [], facts: [f.type === "user-message" ? { ...f, at } : f] };
    },
  };
}
