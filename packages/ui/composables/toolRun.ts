// 続く道具の呼び出しを 1 つの行にまとめる芯（Vue・DOM を import しない）。
// rowsOf の結果（古い → 新しい）を受け、間に文章が入らず続く tool / subagent の行（thinking を挟む物も）を type "toolrun" の 1 行にする。
// ask・assistant の文章・利用者の発言・divider・error 等は切れ目になり、そのまま残る。
import type { ConversationRow, RunTask, ToolRunItem } from "./conversationView";
import { taskStatusText, toolRowStateOf } from "./conversationView";
import type { ConversationEvent } from "../types/conversation";
import { noticeClassOf, permissionCheckOf } from "./systemNotice";
import type { NoticeOf } from "./conversationView";

type Row = ConversationRow;
type Run = Extract<Row, { type: "toolrun" }>;

function isThinking(r: Row): boolean {
  return r.type === "event" && r.event.kind === "assistant_block" && r.event.block === "thinking";
}
function isTool(r: Row): r is ToolRunItem {
  return r.type === "tool" || r.type === "subagent";
}

const FAIL_RE = /fail|error|失敗|エラー/i;
type TaskMeta = { backgrounded?: boolean; taskType?: string };
/** taskId ごとの印（backgrounded は true を見たら true。taskType は在れば覚える）。 */
function taskMetaOf(rows: readonly Row[]): Map<string, TaskMeta> {
  const m = new Map<string, TaskMeta>();
  for (const r of rows) {
    const e = eventOf(r);
    if (e?.kind !== "task") continue;
    const cur = m.get(e.taskId) ?? {};
    if (e.backgrounded === true) cur.backgrounded = true;
    else if (e.backgrounded === false && cur.backgrounded === undefined) cur.backgrounded = false;
    if (e.taskType) cur.taskType = e.taskType;
    m.set(e.taskId, cur);
  }
  return m;
}
function taskLineOf(e: Extract<ConversationEvent, { kind: "task" }>, meta: TaskMeta | undefined): RunTask | null {
  if (e.phase !== "notification") return null;
  if (e.ownedBySubagent) return null;
  // 前景の Bash も約 3 秒で task の event が出る。backgrounded を見た物だけ出す（backgrounded の項目が無い古い center は、今まで通り全部）
  if (meta?.backgrounded === false) return null;
  const type = e.taskType ?? meta?.taskType;
  const status = e.taskStatus;
  const failed = status ? status === "failed" : !!e.summary && FAIL_RE.test(e.summary);
  const head = status ? taskStatusText(status, type) : failed ? taskStatusText("failed", type) : taskStatusText("completed", type);
  return { key: `e${e.seq}`, danger: failed, text: `${head}${e.summary ? `: ${e.summary}` : ""}` };
}
const eventOf = (r: Row) => (r.type === "event" ? r.event : null);

/** 発言の一覧に出さない event（状態・context・成功の turn_end・本文が空の thinking）。 */
function isHidden(r: Row): boolean {
  const e = eventOf(r);
  if (!e) return false;
  if (e.kind === "status" || e.kind === "context") return true;
  if (e.kind === "turn_end") return e.result === "success";
  return e.kind === "assistant_block" && e.block === "thinking" && !e.text.trim();
}

type CheckPlace = { toolIds: Set<string>; bar: boolean };
const LEGACY = "";

/** 行の入れ子（subagent の子）も含めた event（行の順。tool の行の result は seq の位置へ戻す）。 */
function flatEventsOf(rows: readonly Row[]): ConversationEvent[] {
  const out: ConversationEvent[] = [];
  const results: ConversationEvent[] = [];
  const walk = (rs: readonly Row[]) => {
    for (const r of rs) {
      if (r.type === "event") out.push(r.event);
      else if (r.type === "tool" || r.type === "subagent") {
        out.push(r.call);
        if (r.result) results.push(r.result);
        if (r.type === "subagent") walk(r.children);
      } else if (r.type === "ask") {
        out.push(r.ask);
      } else if (r.type === "toolrun") walk(r.items);
    }
  };
  walk(rows);
  for (const res of results) {
    const at = out.findIndex((e) => e.seq > res.seq);
    if (at < 0) out.push(res);
    else out.splice(at, 0, res);
  }
  return out;
}

/**
 * 「許可を確認中」をどこに出すかを 1 か所で決める（行と帯が同時に出ない）。
 * 判定中の道具（tool_use_id ごと）: 親の道具の行に出す。subagent の中の判定（agent_id 付き・子の道具）、行が無い物は帯。
 * id の無い古い event は、結果の無い一番新しい道具があればその行、無ければ帯。
 * 消える条件: done・その道具の結果・利用者の発言・assistant の文・許可の依頼（ask）・status の idle・turn の終わり・中断・停止・再起動。
 */
export function permissionCheckPlaceOf(events: readonly ConversationEvent[]): CheckPlace {
  const pending = new Map<string, { agent?: string }>();
  const calls = new Map<string, ConversationEvent & { kind: "tool_call" }>();
  const done = new Set<string>();
  for (const e of events) {
    if (e.kind === "tool_call") calls.set(e.toolUseId, e);
    else if (e.kind === "tool_result") {
      done.add(e.toolUseId);
      pending.delete(e.toolUseId);
    } else if (e.kind === "turn_end" || e.kind === "divider" || e.kind === "user_message" || e.kind === "ask") pending.clear();
    else if (e.kind === "assistant_block" && e.block === "text" && !e.parentToolUseId && e.text.trim()) pending.clear();
    else if (e.kind === "status" && (e.state === "idle" || e.state === "stopped" || e.state === "error" || e.state === "starting")) pending.clear();
    else {
      const c = permissionCheckOf(e);
      if (!c || e.kind !== "notice") continue;
      const key = e.toolUseId ?? LEGACY;
      if (c === "checking") pending.set(key, e.agentId ? { agent: e.agentId } : {});
      else pending.delete(key);
    }
  }
  const place: CheckPlace = { toolIds: new Set(), bar: false };
  for (const [key, v] of pending) {
    if (v.agent) place.bar = true;
    else if (key === LEGACY) {
      const open = [...calls.values()].filter((c) => !done.has(c.toolUseId) && !c.parentToolUseId);
      const last = open[open.length - 1];
      if (last) place.toolIds.add(last.toolUseId);
      else place.bar = true;
    } else {
      const c = calls.get(key);
      if (c && !c.parentToolUseId && !done.has(key)) place.toolIds.add(key);
      else place.bar = true;
    }
  }
  return place;
}

/** 行の先頭の seq（位置の保持の基準）。通知の行も返す。 */
export function rowSeqOf(r: Row): number | undefined {
  if (r.type === "event") return r.event.seq;
  if (r.type === "tool" || r.type === "subagent") return r.call.seq;
  if (r.type === "toolrun") return r.items[0]?.call.seq;
  if (r.type === "ask") return r.ask.seq || undefined;
  if (r.type === "notices") return r.notices[0]?.seq;
  return undefined;
}

export function groupToolRuns(input: readonly Row[]): Row[] {
  const rows = input.filter((r) => !isHidden(r));
  const metas = taskMetaOf(input);
  const out: Row[] = [];
  let run: ToolRunItem[] | null = null;
  let tasks: RunTask[] = [];
  let notices: NoticeOf[] = [];
  const place = permissionCheckPlaceOf(flatEventsOf(input));
  let pending: Row[] = []; // run の後ろに付いた thinking（次が道具なら吸収、違えば run の外へ）
  const flush = () => {
    if (run) out.push({ key: `r:${run[0]!.key}`, type: "toolrun", items: run, ...(tasks.length ? { tasks } : {}), ...(notices.length ? { notices } : {}) } satisfies Run);
    out.push(...pending);
    run = null;
    tasks = [];
    notices = [];
    pending = [];
  };
  for (const r of rows) {
    const e = eventOf(r);
    const cls = e ? noticeClassOf(e) : null;
    if (e && cls === "hide") continue;
    if (e && cls === "group") {
      if (run) {
        notices.push(e as NoticeOf);
        continue;
      }
      const last = out[out.length - 1];
      if (pending.length === 0 && last?.type === "notices") last.notices.push(e as NoticeOf);
      else {
        flush();
        out.push({ key: `n:${r.key}`, type: "notices", notices: [e as NoticeOf] });
      }
      continue;
    }
    if (isTool(r)) {
      if (run) run.push(r);
      else run = [r];
      pending = [];
    } else if (e?.kind === "task") {
      const t = taskLineOf(e, metas.get(e.taskId));
      if (run) {
        if (t) tasks.push(t);
      } else if (t?.danger) out.push({ key: t.key, type: "event", event: { kind: "notice", level: "error", code: "task", text: t.text, seq: e.seq, at: e.at, sessionId: e.sessionId } as ConversationEvent });
    } else if (run && isThinking(r)) {
      pending.push(r);
    } else {
      flush();
      out.push(r);
    }
  }
  flush();
  // 判定中の道具を含むまとめに印を付ける（置き場の決めは permissionCheckPlaceOf の 1 か所）
  if (place.toolIds.size > 0) {
    for (let i = 0; i < out.length; i++) {
      const r = out[i]!;
      if (r.type === "toolrun" && r.items.some((it) => place.toolIds.has(it.call.toolUseId))) out[i] = { ...r, checking: true };
    }
  }
  return out;
}

export type ToolKind = "command" | "read" | "edit" | "search" | "web" | "subagent" | "mcp" | "other";

const KIND_OF: Record<string, ToolKind> = {
  Bash: "command",
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  WebFetch: "web",
  WebSearch: "web",
  Task: "subagent",
  Agent: "subagent",
};

export function toolKindOf(name: string): ToolKind {
  if (KIND_OF[name]) return KIND_OF[name]!;
  return name.startsWith("mcp__") ? "mcp" : "other";
}

const KIND_ORDER: ToolKind[] = ["command", "read", "edit", "search", "web", "subagent", "mcp", "other"];
const KIND_PHRASE: Record<ToolKind, (n: number) => string> = {
  command: (n) => `コマンド ${n} 回`,
  read: (n) => `読み取り ${n} 件`,
  edit: (n) => `編集 ${n} 件`,
  search: (n) => `検索 ${n} 回`,
  web: (n) => `Web ${n} 回`,
  subagent: (n) => `サブエージェント ${n} 回`,
  mcp: (n) => `MCP ${n} 回`,
  other: (n) => `他のツール ${n} 回`,
};

/** 道具の種類ごとの数を言葉にした要約（「コマンドを 4 回実行、ファイルを 2 件読み取り」）。 */
export function runSummaryOf(items: readonly ToolRunItem[]): string {
  const count = new Map<ToolKind, number>();
  for (const it of items) {
    const k = toolKindOf(it.call.name);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  return KIND_ORDER.filter((k) => count.has(k)).map((k) => KIND_PHRASE[k](count.get(k)!)).join("、");
}

/** 失敗 = 道具そのものの error だけ（断り・中断は含めない）。 */
export function runFailedOf(items: readonly ToolRunItem[]): number {
  return items.filter((it) => toolRowStateOf(it) === "error").length;
}
/** まとめの中の裏の作業（task）で失敗した数。 */
export function runTaskFailedOf(tasks: readonly RunTask[] | undefined): number {
  return (tasks ?? []).filter((x) => x.danger).length;
}
/** 利用者が許可しなかった数。 */
export function runDeniedOf(items: readonly ToolRunItem[]): number {
  return items.filter((it) => toolRowStateOf(it) === "denied").length;
}
/** 中断（利用者の中断・再起動の中断・結果の無いまま turn が終わった物）の数。 */
export function runInterruptedOf(items: readonly ToolRunItem[]): number {
  return items.filter((it) => toolRowStateOf(it) === "interrupted").length;
}

/** 動作中の呼び出し（結果が無く、その後に turn_end が無い最後の物）。 */
export function runRunningOf(items: readonly ToolRunItem[]): ToolRunItem | null {
  for (let i = items.length - 1; i >= 0; i--) if (toolRowStateOf(items[i]!) === "running") return items[i]!;
  return null;
}

/** まとまりの開閉の印: どれかの呼び出しが持てば開いたとみなす（前に足されても、後ろに増えても保たれる）。 */
export const runOpenKeyOf = (itemKey: string) => `${itemKey}:run`;
export function runIsOpen(items: readonly ToolRunItem[], isOpen: (key: string) => boolean): boolean {
  return items.some((it) => isOpen(runOpenKeyOf(it.key)));
}
/** 開閉で切り替える key（開いていれば印を持つ全部、閉じていれば先頭）。 */
export function runToggleKeys(items: readonly ToolRunItem[], isOpen: (key: string) => boolean): string[] {
  const held = items.filter((it) => isOpen(runOpenKeyOf(it.key))).map((it) => runOpenKeyOf(it.key));
  return held.length > 0 ? held : items.length > 0 ? [runOpenKeyOf(items[0]!.key)] : [];
}

const SHORT_MAX = 80;
function oneLine(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > SHORT_MAX ? `${t.slice(0, SHORT_MAX - 1)}…` : t;
}
function baseName(p: string): string {
  const i = p.replace(/\/+$/, "").lastIndexOf("/");
  return i >= 0 ? p.slice(i + 1) : p;
}

/** 1 呼び出しの短い対象（command の説明か、無ければ command の先頭。file は名前。知らない道具は空）。 */
export function toolTargetOf(call: { name: string; input: unknown }): string {
  const input = call.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const rec = input as Record<string, unknown>;
  const str = (f: string) => (typeof rec[f] === "string" && rec[f] ? (rec[f] as string) : "");
  switch (toolKindOf(call.name)) {
    case "command":
      return oneLine(str("description") || str("command"));
    case "read":
    case "edit": {
      const f = str("file_path") || str("notebook_path");
      return f ? baseName(f) : "";
    }
    case "search":
      return oneLine(str("pattern"));
    case "web":
      return oneLine(str("query") || str("url"));
    case "subagent":
      return oneLine(str("description") || str("prompt"));
    default:
      return "";
  }
}

/** 一覧の 1 行 / 動作中の行: 「種類 対象」。 */
export function toolShortLineOf(call: { name: string; input: unknown }): string {
  const t = toolTargetOf(call);
  return t ? `${call.name}: ${t}` : call.name;
}


/** 裏（background）で動いている数。まとめの「動いている印」は前景（runRunningOf）だけで回し、裏は数で出す。 */
export function runBackgroundOf(items: readonly ToolRunItem[]): number {
  return items.filter((it) => toolRowStateOf(it) === "background").length;
}

/** 状態の帯に「許可を確認中」を出すか（行に出さない判定が在る時だけ。置き場の決めは permissionCheckPlaceOf）。 */
export function barPermissionCheckingOf(events: readonly ConversationEvent[]): boolean {
  return permissionCheckPlaceOf(events).bar;
}

/** 「通知 N 件」の開閉。まとめの先頭が変わっても（過去を読み足す・通知が増える）開いたままにする為、通知 1 件ごとの key（nk:<seq>）のどれかが開いていれば開く。 */
export const noticeKey = (n: NoticeOf): string => `nk:${n.seq}`;
export function noticeGroupOpen(isOpen: (key: string) => boolean, notices: readonly NoticeOf[]): boolean {
  return notices.some((n) => isOpen(noticeKey(n)));
}
/** 開閉で toggle する key（開いていれば開いている key を全部、閉じていれば先頭の 1 つ）。 */
export function noticeGroupToggleKeys(isOpen: (key: string) => boolean, notices: readonly NoticeOf[]): string[] {
  const open = notices.filter((n) => isOpen(noticeKey(n))).map(noticeKey);
  return open.length > 0 ? open : notices[0] ? [noticeKey(notices[0])] : [];
}
