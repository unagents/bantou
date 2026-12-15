// 続く道具の呼び出しを 1 つの行にまとめる芯（Vue・DOM を import しない）。
// rowsOf の結果（古い → 新しい）を受け、間に文章が入らず続く tool / subagent の行（thinking を挟む物も）を type "toolrun" の 1 行にする。
// ask・assistant の文章・利用者の発言・divider・error 等は切れ目になり、そのまま残る。
import type { ConversationRow, RunTask, ToolRunItem } from "./conversationView";
import { taskStatusText, toolRowStateOf } from "./conversationView";
import type { ConversationEvent } from "../types/conversation";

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

export function groupToolRuns(input: readonly Row[]): Row[] {
  const rows = input.filter((r) => !isHidden(r));
  const metas = taskMetaOf(input);
  const out: Row[] = [];
  let run: ToolRunItem[] | null = null;
  let tasks: RunTask[] = [];
  let pending: Row[] = []; // run の後ろに付いた thinking（次が道具なら吸収、違えば run の外へ）
  const flush = () => {
    if (run) out.push({ key: `r:${run[0]!.key}`, type: "toolrun", items: run, ...(tasks.length ? { tasks } : {}) } satisfies Run);
    out.push(...pending);
    run = null;
    tasks = [];
    pending = [];
  };
  for (const r of rows) {
    const e = eventOf(r);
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
