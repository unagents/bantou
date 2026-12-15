// 続く道具の呼び出しを 1 つの行にまとめる芯（Vue・DOM を import しない）。
// rowsOf の結果（古い → 新しい）を受け、間に文章が入らず続く tool / subagent の行（thinking を挟む物も）を type "toolrun" の 1 行にする。
// ask・assistant の文章・利用者の発言・divider・error 等は切れ目になり、そのまま残る。
import type { ConversationRow, ToolRunItem } from "./conversationView";
import { toolRowStateOf } from "./conversationView";

type Row = ConversationRow;
type Run = Extract<Row, { type: "toolrun" }>;

function isThinking(r: Row): boolean {
  return r.type === "event" && r.event.kind === "assistant_block" && r.event.block === "thinking";
}
function isTool(r: Row): r is ToolRunItem {
  return r.type === "tool" || r.type === "subagent";
}

export function groupToolRuns(rows: readonly Row[]): Row[] {
  const out: Row[] = [];
  let run: ToolRunItem[] | null = null;
  let pending: Row[] = []; // run の後ろに付いた thinking（次が道具なら吸収、違えば run の外へ）
  const flush = () => {
    if (run) out.push({ key: `r:${run[0]!.key}`, type: "toolrun", items: run } satisfies Run);
    out.push(...pending);
    run = null;
    pending = [];
  };
  for (const r of rows) {
    if (isTool(r)) {
      if (run) run.push(r);
      else run = [r];
      pending = [];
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
  command: (n) => `コマンドを ${n} 回実行`,
  read: (n) => `ファイルを ${n} 件読み取り`,
  edit: (n) => `ファイルを ${n} 件編集`,
  search: (n) => `ファイルを ${n} 回検索`,
  web: (n) => `Web を ${n} 回調査`,
  subagent: (n) => `サブエージェントを ${n} 回実行`,
  mcp: (n) => `MCP ツールを ${n} 回使用`,
  other: (n) => `ツールを ${n} 回使用`,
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
