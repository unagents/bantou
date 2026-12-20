// 会話の表示の外枠（ConversationView.vue）の芯（設計 3.4.3・6、計画 UI2）。Vue・DOM を import しない（test で単独に動かす）。
// - rowsOf: store の event と進行中の partial を、描く行の並び（古い → 新しい）にする。
// - VirtualRows: 行の高さ（測った物 / 見積もり）から、描く範囲と上下の余白を出す。高さの変わる行は measure で直す。
// - ScrollFollow: 一番下に居る時だけ付いて行く。上を読んでいる時は、見ている行（anchor）の位置を保つ。

import type { ConversationEvent, TaskBody, ToolCallBody, ToolResultBody } from "../types/conversation";
import type { PartialText } from "./conversationStore";

type Ev<K extends ConversationEvent["kind"]> = Extract<ConversationEvent, { kind: K }>;
export type ToolCallEvent = Ev<"tool_call">;
export type ToolResultEvent = Ev<"tool_result">;
export type TaskEvent = Ev<"task">;
export type AskEvent = Ev<"ask">;
export type AskResolvedEvent = Ev<"ask_resolved">;

export type ConversationRow =
  | { key: string; type: "event"; event: ConversationEvent }
  /** 進行中の block（まだ確定していない文）。 */
  | { key: string; type: "partial"; partial: PartialText }
  /** 一番上の印（会話の始まり / ここより前は残っていない）。仮想 scroll の行にして、出た時も anchor で位置を保つ。 */
  | { key: string; type: "edge"; mark: EdgeMark }
  /** 道具の呼び出しと対の結果（UI3）。key は `t:<toolUseId>`（結果が来ても変わらない）。 */
  | ({ key: string; type: "tool"; call: ToolCallEvent; result?: ToolResultEvent } & ToolEnd)
  /** subagent（Task / Agent 等）: 親の呼び出しの下に、parentToolUseId が同じ子をまとめる。key は `t:<toolUseId>`（子が来ても変わらない）。 */
  | ({ key: string; type: "subagent"; call: ToolCallEvent; result?: ToolResultEvent; children: ConversationRow[]; tasks: TaskEvent[] } & ToolEnd)
  /** 問いと確定（UI4）。key は `a:<askId>`（pendingAsks から来ても、event の ask が来ても、確定しても変わらない）。 */
  | { key: string; type: "ask"; ask: AskEvent; resolved?: AskResolvedEvent }
  /** 間に文章が入らず続く道具の呼び出し（thinking を挟む物も）の 1 つのまとまり（toolRun.ts の groupToolRuns が作る）。key は `r:<先頭の呼び出しの key>`。 */
  | { key: string; type: "toolrun"; items: ToolRunItem[]; tasks?: RunTask[]; /** まとめの途中に来た「まとめる」通知（まとめを割らずに中へ入れる） */ notices?: NoticeOf[]; /** 許可の判定が続いている（「許可を確認中」を出す） */ checking?: boolean }
  /** 続く「まとめる」通知の 1 行（「通知 N 件」）。key は `n:<先頭の key>`。 */
  | { key: string; type: "notices"; notices: NoticeOf[] };
export type NoticeOf = Extract<ConversationEvent, { kind: "notice" }>;
/** まとめの中に 1 行で出す裏の作業の終わり。 */
export type RunTask = { key: string; text: string; danger: boolean };

/**
 * 呼び出しの終わり方。ended: この呼び出しより後に turn_end が在る（結果が無ければ動作中ではない）。
 * outcome: error の結果の理由。denied=利用者が許可を断った（ask_resolved deny の後の同じ道具の error）、
 * interrupted=直後の turn_end が interrupted（利用者の中断・再起動の中断）。無ければ道具そのものの error。
 */
export type ToolEnd = { ended?: boolean; outcome?: "denied" | "interrupted"; /** 許可の問いに答えが無く、実行前 */ waiting?: boolean; /** background で起動し、同じ toolUseId の task の notification がまだ来ていない（裏で実行中） */ background?: boolean };

/** まとまりの 1 つ（道具か subagent の行）。 */
export type ToolRunItem = Extract<ConversationRow, { type: "tool" | "subagent" }>;

/** center が再起動の中断で足す tool_result の文（interrupted-turn.ts の RESTART_INTERRUPT_TEXT）。失敗でなく中断に数える。 */
export const RESTART_INTERRUPT_TEXT = "再起動で中断した";
function isRestartInterrupt(content: unknown): boolean {
  return typeof content === "string" && content === RESTART_INTERRUPT_TEXT;
}

/** subagent を起こす道具の名前（子がまだ無くても subagent として描く）。 */
export const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);

/**
 * 描く行の並び。
 * - tool_call と同じ toolUseId の tool_result は 1 つの行（type "tool"）。結果だけ在る（呼び出しが頁の外）時は event の行。
 * - parentToolUseId が在る event は、その toolUseId の呼び出しの行（type "subagent"）の children に入る（入れ子も可）。親が頁の外なら上の層の行。
 * - task の event は、toolUseId（無ければ taskId）が subagent の toolUseId と同じならその見出しの進みに入る。
 * - 確定した block と同じ messageId:index の partial は出さない（確定の方を描く）。edge が在れば一番上に置く。
 * - ask と同じ askId の ask_resolved は 1 つの行（type "ask"）。ask が頁の外の ask_resolved は event の行。
 * - pendingAsks（開いた時に引いた待ちの問い）は、event に同じ askId の ask・ask_resolved が無い物だけ末尾に置く。
 */
export function rowsOf(
  events: readonly ConversationEvent[],
  partials?: ReadonlyMap<string, PartialText>,
  edge?: EdgeMark | null,
  pendingAsks?: readonly AskEvent[],
): ConversationRow[] {
  const asks = new Set<string>();
  const resolvedOf = new Map<string, AskResolvedEvent>();
  const placedAsks = new Set<string>();
  const calls = new Map<string, ToolCallEvent>();
  const results = new Map<string, ToolResultEvent>();
  const parents = new Set<string>();
  for (const e of events) {
    if (e.kind === "tool_call") calls.set(e.toolUseId, e);
    else if (e.kind === "tool_result") results.set(e.toolUseId, e);
    else if (e.kind === "ask") asks.add(e.askId);
    else if (e.kind === "ask_resolved") resolvedOf.set(e.askId, e);
    const parent = "parentToolUseId" in e ? e.parentToolUseId : undefined;
    if (parent) parents.add(parent);
  }
  // 各 event の後で最初の turn_end（seq 昇順の events を後ろから 1 回走査して求める）
  const endAfterSeq = new Map<number, Ev<"turn_end">>();
  for (let i = events.length - 1, next: Ev<"turn_end"> | undefined; i >= 0; i--) {
    const e = events[i]!;
    if (next) endAfterSeq.set(e.seq, next);
    if (e.kind === "turn_end") next = e;
  }
  const endAfter = (seq: number) => endAfterSeq.get(seq);
  const inputKey = (v: unknown) => {
    try {
      return JSON.stringify(v) ?? "";
    } catch {
      return "";
    }
  };
  // 断り: ask_resolved(deny) の後の、同じ道具の error の結果を 1 つずつ割り当てる（ask に toolUseId が無いので、道具名と入力の一致で探す）
  const denied = new Set<string>();
  for (const r of events) {
    if (r.kind !== "ask_resolved" || r.decision !== "deny") continue;
    const ask = events.find((x): x is AskEvent => x.kind === "ask" && x.askId === r.askId);
    if (!ask) continue;
    const cands = [...results.values()].filter((x) => x.isError && x.seq > r.seq && !denied.has(x.toolUseId) && calls.get(x.toolUseId)?.name === ask.toolName);
    cands.sort((a, b) => a.seq - b.seq);
    const hit = cands.find((x) => inputKey(calls.get(x.toolUseId)!.input) === inputKey(ask.input)) ?? cands[0];
    if (hit) denied.add(hit.toolUseId);
  }
  const notified = new Set<string>();
  for (const e of events) if (e.kind === "task" && e.phase === "notification" && e.toolUseId) notified.add(e.toolUseId);
  const endOf = (call: ToolCallEvent, result: ToolResultEvent | undefined): ToolEnd => {
    const te = endAfter(call.seq);
    const out: ToolEnd = {};
    if (result?.backgrounded && !notified.has(call.toolUseId)) out.background = true;
    if (te) out.ended = true;
    if (!result && !te) {
      const hit = events.find((x): x is AskEvent => x.kind === "ask" && x.seq < call.seq + 1000000 && x.toolName === call.name && !resolvedOf.has(x.askId) && inputKey(x.input) === inputKey(call.input));
      if (hit) out.waiting = true;
    }
    if (result?.isError && result.outcome) out.outcome = result.outcome; // center が分けた理由。無い（古い center）時だけ、下の推測
    else if (result?.isError) {
      if (denied.has(call.toolUseId)) out.outcome = "denied";
      else if (isRestartInterrupt(result.content)) out.outcome = "interrupted";
      else {
        const t = endAfter(result.seq);
        // 中断とみなすのは、その結果が turn の最後（結果と turn_end の間に、他の呼び出し・発言が無い）の時だけ
        if (t && t.result === "interrupted" && !events.some((x) => x.seq > result.seq && x.seq < t.seq && (x.kind === "tool_call" || x.kind === "assistant_block"))) out.outcome = "interrupted";
      }
    }
    return out;
  };
  const groups = new Map<string, Extract<ConversationRow, { type: "subagent" }>>();
  const rows: ConversationRow[] = [];
  const placeOf = (e: ConversationEvent): ConversationRow[] => {
    const parent = "parentToolUseId" in e ? e.parentToolUseId : undefined;
    const g = parent ? groups.get(parent) : undefined;
    return g ? g.children : rows;
  };
  for (const e of events) {
    if (e.kind === "tool_result" && calls.has(e.toolUseId)) continue; // 呼び出しの行に入る
    if (e.kind === "ask_resolved" && asks.has(e.askId)) continue; // 問いの行に入る
    if (e.kind === "ask") {
      if (placedAsks.has(e.askId)) continue;
      placedAsks.add(e.askId);
      rows.push({ key: `a:${e.askId}`, type: "ask", ask: e, resolved: resolvedOf.get(e.askId) });
      continue;
    }
    if (e.kind === "task") {
      const g = groups.get(e.toolUseId ?? e.taskId);
      if (g) {
        g.tasks.push(e);
        continue;
      }
    }
    const into = placeOf(e);
    if (e.kind === "tool_call") {
      const result = results.get(e.toolUseId);
      if (parents.has(e.toolUseId) || SUBAGENT_TOOLS.has(e.name)) {
        const g = { key: `t:${e.toolUseId}`, type: "subagent" as const, call: e, result, children: [], tasks: [], ...endOf(e, result) };
        groups.set(e.toolUseId, g);
        into.push(g);
      } else into.push({ key: `t:${e.toolUseId}`, type: "tool", call: e, result, ...endOf(e, result) });
      continue;
    }
    into.push({ key: `e${e.seq}`, type: "event", event: e });
  }
  for (const a of pendingAsks ?? []) {
    if (asks.has(a.askId) || resolvedOf.has(a.askId)) continue;
    asks.add(a.askId);
    rows.push({ key: `a:${a.askId}`, type: "ask", ask: a });
  }
  if (edge) rows.unshift({ key: `edge:${edge.kind}`, type: "edge", mark: edge });
  if (partials && partials.size > 0) {
    const done = new Set<string>();
    for (const e of events) if (e.kind === "assistant_block") done.add(`${e.messageId}:${e.index}`);
    for (const [k, p] of partials) if (!done.has(k) && (p.text || p.thinking)) rows.push({ key: `p${k}`, type: "partial", partial: p });
  }
  return rows;
}

// ---- 道具の呼び出しの 1 行と結果（UI3） ----

export type ToolState = "running" | "success" | "error";

export function toolStateOf(result: Pick<ToolResultBody, "isError"> | undefined): ToolState {
  if (!result) return "running";
  return result.isError ? "error" : "success";
}

/** 行の表示の状態: 道具の状態に、断られた / 中断（結果の無いまま turn が終わった物も）を足す。 */
export type ToolRowState = ToolState | "denied" | "interrupted" | "waiting" | "background";

export function toolRowStateOf(it: { result?: Pick<ToolResultBody, "isError">; ended?: boolean; outcome?: "denied" | "interrupted"; waiting?: boolean; background?: boolean }): ToolRowState {
  if (!it.result) return it.ended ? "interrupted" : it.waiting ? "waiting" : "running";
  if (it.background && !it.result.isError) return "background";
  if (it.result.isError && it.outcome) return it.outcome;
  return toolStateOf(it.result);
}

export const TOOL_STATE_LABEL: Record<ToolRowState, string> = { running: "実行中", success: "成功", error: "失敗", denied: "許可しなかった", interrupted: "中断", waiting: "許可待ち", background: "実行中（裏）" };

export function toolStateClassOf(state: ToolRowState): string {
  return state === "error" ? "text-(--color-cork-danger-text)" : state === "denied" || state === "interrupted" || state === "waiting" || state === "background" ? "text-(--color-cork-muted)" : state === "running" ? "text-(--color-cork-muted) animate-pulse" : "text-(--color-cork-success-text)";
}

/** 要約の長さの上限（文字） */
export const SUMMARY_MAX = 160;

const SUMMARY_FIELDS: Record<string, string[]> = {
  Bash: ["command"],
  Read: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  Write: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Grep: ["pattern"],
  Glob: ["pattern"],
  WebFetch: ["url"],
  WebSearch: ["query"],
  Task: ["description", "prompt"],
  Agent: ["description", "prompt"],
};

function clip(text: string, max = SUMMARY_MAX): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function stringOf(v: unknown): string {
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return String(v);
  }
}

/** 入力の要約の 1 行。Bash は command、Read・Edit は file の path 等。知らない道具は入力の先頭。 */
export function toolSummaryOf(call: Pick<ToolCallBody, "name" | "input">): string {
  const input = call.input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>;
    for (const f of SUMMARY_FIELDS[call.name] ?? []) {
      const v = rec[f];
      if (typeof v === "string" && v) return clip(v);
    }
    const first = Object.values(rec)[0];
    if (first !== undefined) return clip(stringOf(first));
    return "";
  }
  return input === undefined || input === null ? "" : clip(stringOf(input));
}

/** 閉じている時の 1 行（名前と要約）。 */
export function toolLineOf(call: Pick<ToolCallBody, "name" | "input">): string {
  const s = toolSummaryOf(call);
  return s ? `${call.name}: ${s}` : call.name;
}

/** 入力を整形した JSON */
export function formatInput(input: unknown): string {
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2) ?? "";
  } catch {
    return String(input);
  }
}

/** 結果の中身を文に（文字列 / text block の配列 / その他は JSON）。 */
export function resultTextOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === "object" && "text" in b && typeof (b as { text: unknown }).text === "string" ? (b as { text: string }).text : formatInput(b)))
      .join("\n");
  }
  if (content === undefined || content === null) return "";
  return formatInput(content);
}

/** 長い結果の、最初に見せる行の数 */
export const RESULT_HEAD_LINES = 20;

/** 先頭 n 行と、残りの行の数。 */
export function headLines(text: string, n = RESULT_HEAD_LINES): { head: string; rest: number } {
  const lines = text.split("\n");
  if (lines.length <= n) return { head: text, rest: 0 };
  return { head: lines.slice(0, n).join("\n"), rest: lines.length - n };
}

/** 裏の作業の終わりの文（claude の status のまま。subagent の物は「サブエージェント」と書く）。 */
export function taskStatusText(status: string, taskType?: string): string {
  const who = taskType === "local_agent" ? "裏のサブエージェント" : "裏の作業";
  return status === "failed" ? `${who}が失敗` : status === "stopped" ? `${who}を止めた` : `${who}が終わった`;
}

/** subagent の見出しの 1 行: 「subagent: 説明（n 件）」と最後の task の進み。 */
export function subagentLineOf(row: { call: Pick<ToolCallBody, "name" | "input">; children: readonly unknown[] }): string {
  return `サブエージェント: ${toolSummaryOf(row.call) || row.call.name}（${row.children.length} 件）`;
}

export function taskProgressOf(tasks: readonly Pick<TaskBody, "phase" | "summary" | "taskStatus" | "taskType">[]): string | null {
  const last = tasks[tasks.length - 1];
  if (!last) return null;
  if (last.phase === "notification" && last.taskStatus) return `${taskStatusText(last.taskStatus, last.taskType)}${last.summary ? `: ${clip(last.summary)}` : ""}`;
  const phase = last.phase === "started" ? "始めた" : last.phase;
  return last.summary ? `${phase}: ${clip(last.summary)}` : phase;
}

/**
 * 開閉の状態を session ごとに覚える（行の key で）。session を切り替えて戻っても開いた行は開いたまま。
 * version は変わる度に増える（画面の側が描き直しの合図に使う）。
 */
export class ExpandState {
  private open = new Map<string, Set<string>>();
  version = 0;

  isOpen(session: string, key: string): boolean {
    return this.open.get(session)?.has(key) ?? false;
  }

  toggle(session: string, key: string, to?: boolean): boolean {
    let set = this.open.get(session);
    if (!set) this.open.set(session, (set = new Set()));
    const next = to ?? !set.has(key);
    if (next) set.add(key);
    else set.delete(key);
    this.version++;
    return next;
  }
}

/** 画面が使う 1 つ（部品が作り直されても開閉を覚えている）。 */
export const conversationExpand = new ExpandState();

export interface VirtualRange {
  start: number;
  /** 含まない */
  end: number;
  padTop: number;
  padBottom: number;
  total: number;
}

/** 行の高さを持ち、見えている範囲を出す。行は key で覚える（上に古い行が足されても測った高さが残る）。 */
export class VirtualRows {
  private keys: string[] = [];
  private heights = new Map<string, number>();
  private offsets: number[] = [0];

  constructor(
    readonly estimate = 64,
    readonly overscan = 6,
  ) {}

  setKeys(keys: readonly string[]): void {
    this.keys = [...keys];
    this.rebuild();
  }

  get count(): number {
    return this.keys.length;
  }

  heightOf(i: number): number {
    return this.heights.get(this.keys[i] ?? "") ?? this.estimate;
  }

  /** 行 i の上端 */
  offsetOf(i: number): number {
    return this.offsets[Math.max(0, Math.min(i, this.keys.length))] ?? 0;
  }

  get total(): number {
    return this.offsets[this.keys.length] ?? 0;
  }

  indexOfKey(key: string): number {
    return this.keys.indexOf(key);
  }

  keyAt(i: number): string | undefined {
    return this.keys[i];
  }

  /** 測った高さを入れる。変わったら true。 */
  measure(key: string, height: number): boolean {
    if (this.heights.get(key) === height) return false;
    this.heights.set(key, height);
    this.rebuild();
    return true;
  }

  /** y を含む行の番号 */
  indexAt(y: number): number {
    let lo = 0;
    let hi = this.keys.length - 1;
    if (hi < 0) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.offsets[mid] ?? 0) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  range(scrollTop: number, viewport: number): VirtualRange {
    const n = this.keys.length;
    const total = this.total;
    if (n === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0, total };
    const first = this.indexAt(Math.max(0, scrollTop));
    const last = this.indexAt(Math.max(0, scrollTop + viewport - 1));
    const start = Math.max(0, first - this.overscan);
    const end = Math.min(n, last + 1 + this.overscan);
    return { start, end, padTop: this.offsetOf(start), padBottom: total - this.offsetOf(end), total };
  }

  /** 測った高さのうち、今の行に無い物を捨てる（古い event が捨てられた時）。 */
  prune(): void {
    const live = new Set(this.keys);
    for (const k of this.heights.keys()) if (!live.has(k)) this.heights.delete(k);
  }

  private rebuild(): void {
    const o = new Array<number>(this.keys.length + 1);
    o[0] = 0;
    for (let i = 0; i < this.keys.length; i++) o[i + 1] = (o[i] ?? 0) + this.heightOf(i);
    this.offsets = o;
  }
}

/** 見ている位置の印: 一番上に見えている行と、その行の上端から scrollTop までの差。 */
export interface ScrollAnchor {
  key: string;
  offset: number;
  /** その行の seq（resync や memory の上限で行が消えた時に、一番近い行を探す） */
  seq?: number;
}

/** 一番下と見なす余裕（px） */
export const BOTTOM_SLACK = 24;

export function isAtBottom(scrollTop: number, viewport: number, total: number, slack = BOTTOM_SLACK): boolean {
  return total - (scrollTop + viewport) <= slack;
}

/**
 * 付いて行きと位置の保ち方。
 * - 行・高さが変わる前に capture() し、変わった後に resolve() で新しい scrollTop を得る。
 * - 一番下に居た → 新しい一番下（付いて行く）。上を読んでいた → anchor の行の上端 + 差（上に行が足されても、上の行の高さが変わっても動かない）。
 * - 上を読んでいる間に足された行は unseen に数える（「新しい発言 n 件」）。一番下に戻ると 0。
 */
export class ScrollFollow {
  atBottom = true;
  unseen = 0;
  private anchor: ScrollAnchor | null = null;
  private lastKey: string | undefined;
  /**
   * 基準の行が消えて、近い行へ置き直した印。利用者が scroll するまで古い頁を取りに行かない
   * （置き直した先が上の端に近くても、続けて before の頁を取らない）。
   */
  holdOlder = false;

  /** seqOf: 行の key → seq（seq を持たない行は undefined） */
  constructor(
    private readonly rows: VirtualRows,
    private readonly seqOf: (key: string) => number | undefined = () => undefined,
  ) {}

  /**
   * scroll した時。付いて行く状態は、利用者の操作（byUser: wheel・touch・key・scrollbar の drag）で一番下から離れた時だけ外す。
   * プログラムが設定した scroll・scroll anchoring・窓の大きさの変化による動きでは外さない（一番下に着いたら付ける）。
   */
  onScroll(scrollTop: number, viewport: number, byUser = true): void {
    const bottom = isAtBottom(scrollTop, viewport, this.rows.total);
    if (bottom) this.atBottom = true;
    else if (byUser) this.atBottom = false;
    if (byUser) this.holdOlder = false;
    if (this.atBottom) this.unseen = 0;
  }

  capture(scrollTop: number): void {
    if (this.rows.count === 0) {
      this.anchor = null;
      return;
    }
    const i = this.rows.indexAt(scrollTop);
    const key = this.rows.keyAt(i);
    this.anchor = key === undefined ? null : { key, offset: scrollTop - this.rows.offsetOf(i), seq: this.seqOf(key) };
    this.lastKey = this.rows.keyAt(this.rows.count - 1);
  }

  /** 行の並びが変わった後の scrollTop */
  resolve(viewport: number): number {
    const bottom = Math.max(0, this.rows.total - viewport);
    if (this.atBottom) {
      this.unseen = 0;
      return bottom;
    }
    // 上を読んでいる: 前の最後の行より後ろに足された行を数える
    if (this.lastKey !== undefined) {
      const at = this.rows.indexOfKey(this.lastKey);
      if (at >= 0) this.unseen += this.rows.count - 1 - at;
    }
    this.lastKey = this.rows.keyAt(this.rows.count - 1);
    if (!this.anchor) return 0;
    const i = this.rows.indexOfKey(this.anchor.key);
    if (i < 0) return this.nearest(this.anchor.seq, bottom);
    return Math.min(bottom, this.rows.offsetOf(i) + this.anchor.offset);
  }

  /** 基準の行が消えた時（resync・memory の上限）: 残っている行の中で seq が一番近い行の上端。無ければ一番下。 */
  private nearest(seq: number | undefined, bottom: number): number {
    this.holdOlder = true;
    if (seq === undefined) return bottom;
    let best = -1;
    let dist = Infinity;
    for (let j = 0; j < this.rows.count; j++) {
      const k = this.rows.keyAt(j);
      const s = k === undefined ? undefined : this.seqOf(k);
      if (s === undefined) continue;
      const d = Math.abs(s - seq);
      if (d < dist) {
        dist = d;
        best = j;
      }
    }
    if (best < 0) return bottom;
    this.anchor = { key: this.rows.keyAt(best)!, offset: 0, seq: this.seqOf(this.rows.keyAt(best)!) };
    return Math.min(bottom, this.rows.offsetOf(best));
  }

  /** 「新しい発言 n 件」を押した時 */
  jumpToBottom(viewport: number): number {
    this.atBottom = true;
    this.unseen = 0;
    return Math.max(0, this.rows.total - viewport);
  }
}

export function oneLineDanger(e: ConversationEvent): boolean {
  return (e.kind === "turn_end" && e.result === "error") || (e.kind === "notice" && e.level === "error");
}

/** turn の終わりの、よく出る理由（知らない物はそのまま出す）。 */
const TURN_REASON: Record<string, string> = {
  error_max_turns: "回数の上限",
  error_during_execution: "実行中のエラー",
  error_max_budget_usd: "費用の上限",
  error_max_structured_output_retries: "構造化出力の再試行の上限",
};

/** 他の kind の仮の 1 行（UI3・UI4 で部品にする）。長い出力を省いた時は「省略（元の大きさ）」の印を足す。 */
export function oneLineOf(e: ConversationEvent): string {
  switch (e.kind) {
    case "tool_call":
      return withTruncation(`tool: ${e.name}`, e);
    case "tool_result":
      return withTruncation(`tool result${e.isError ? " (error)" : ""}`, e);
    case "ask":
      return `ask: ${e.type} ${e.toolName}`;
    case "ask_resolved":
      return `ask resolved: ${e.decision}`;
    case "task":
      return `task ${e.phase}${e.summary ? `: ${e.summary}` : ""}`;
    case "status":
      return `status: ${e.state}`;
    case "turn_end":
      return e.result === "interrupted" ? (e.reason === "restart" ? "再起動で中断した" : "中断した") : e.result === "error" ? `エラーで終わった${e.reason ? `: ${TURN_REASON[e.reason] ?? e.reason}` : ""}` : "終わった";
    case "context":
      return `context: ${Math.round(e.percentage)}%`;
    case "divider":
      return e.reason === "migrated" ? "— 会話の表示へ移った（前の会話はここより上） —" : e.reason === "compact" ? "— 会話を圧縮した —" : e.reason === "clear" ? "— 会話を新しくした —" : e.reason === "resession" ? "— リセッション —" : e.reason === "wake" ? "— 起床 —" : e.reason === "restart" ? "— 再起動 —" : `— ${e.reason} —`;
    case "notice":
      if (e.code === "system:compact") return "— 会話を圧縮した —";
      return e.text;
    case "resync":
      return "resync";
    default:
      return e.kind;
  }
}

// ---- 上の端での取り足しと終わりの印（設計 3.4.2・3.4.6、計画 UI10） ----

/** 最初の表示で、描いた高さが窓の高さ × この倍に足りなければ取り足す。 */
export const FILL_RATIO = 1.5;
/** 最初の表示で取り足す頁の上限。 */
export const FILL_MAX_PAGES = 5;

/** 上の端から 1 画面の所に来たら before の頁を取る。 */
export function nearTop(scrollTop: number, viewport: number): boolean {
  return scrollTop <= viewport;
}

/**
 * 上に頁を足す係。取っている最中は重ねて取らない。
 * - maybeLoad: 上の端から 1 画面の所で hasOlder なら load を呼ぶ（足せた件数を返す。呼ばなかったら null）。
 * - fillInitial: 描いた高さが窓 × 1.5 に足りない間、最大 5 頁まで取り足す。
 */
export class OlderLoader {
  loading = false;

  async maybeLoad(scrollTop: number, viewport: number, hasOlder: boolean, load: () => Promise<number>): Promise<number | null> {
    if (!hasOlder || !nearTop(scrollTop, viewport)) return null;
    return this.run(load);
  }

  async fillInitial(viewport: number, height: () => number, hasOlder: () => boolean, load: () => Promise<number>): Promise<number> {
    let pages = 0;
    while (pages < FILL_MAX_PAGES && hasOlder() && height() < viewport * FILL_RATIO) {
      const n = await this.run(load);
      if (n === null) break; // 他の取り足しの最中
      pages++;
      if (n === 0) break;
    }
    return pages;
  }

  private async run(load: () => Promise<number>): Promise<number | null> {
    if (this.loading) return null;
    this.loading = true;
    try {
      return await load();
    } finally {
      this.loading = false;
    }
  }
}

/** 一番上の印。hasOlder が残っている間は無し。 */
export type EdgeMark = { kind: "start"; label: string } | { kind: "lost"; label: string };

export function edgeMarkOf(state: { hasOlder: boolean; truncatedBefore: boolean } | undefined): EdgeMark | null {
  if (!state || state.hasOlder) return null;
  return state.truncatedBefore ? { kind: "lost", label: "ここより前は残っていない" } : { kind: "start", label: "会話の始まり" };
}

/** byte の数を人の読める大きさに。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

/** 長い出力を省いた印（tool_call・tool_result の truncated）。省いていなければ null。 */
export function truncationMarkOf(e: ConversationEvent): string | null {
  if ((e.kind !== "tool_call" && e.kind !== "tool_result") || !e.truncated) return null;
  return e.originalBytes !== undefined ? `省略（元の大きさ ${formatBytes(e.originalBytes)}）` : "省略";
}

function withTruncation(line: string, e: ConversationEvent): string {
  const mark = truncationMarkOf(e);
  return mark ? `${line} ${mark}` : line;
}
