/**
 * 一時チャット（sub）の MCP 窓口の道具の絞り（許可リスト）と、sub だけの道具 main_conversation・send_to_main。
 * 役割 sub の token で繋いだ時だけ使う（tools.ts の registerSessionTools の deps.sub）。許可に無い道具は tools/list に出ず、呼んでも center が断る。
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { IMAGE_ONLY_TEXT, type ConversationEvent, type ConversationPage } from "../conversation/types.js";
import type { SendToMain } from "./send-to-main.js";
import { SEND_TO_MAIN_MAX_CHARS } from "./send-to-main.js";

/** bantou の窓口（/mcp/session）で sub に許す道具。ここに無い物は（今後増える物も）断る。 */
export const SUB_ALLOWED_TOOLS: readonly string[] = ["remote_list", "task_status", "main_conversation", "send_to_main", "approval_get", "approval_check"];
/** 統括の MCP（coordinator）で sub に許す道具（読むだけ）。 */
export const SUB_ALLOWED_COORDINATOR_TOOLS: readonly string[] = ["session_brief"];

export const subDeniedMessage = (name: string): string => `一時チャットでは「${name}」は使えない（読むだけの道具と main への送信だけ許している）。変える作業は main の cap に任せる`;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const json = (value: unknown, isError = false): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) });

/**
 * 許可に無い道具を tools/list から外し、tools/call を日本語の理由で断る。
 * registered = これまでに登録した道具（名前 → 登録の控え）。登録が全部済んだ後に呼ぶ。
 */
export function restrictToSub(server: McpServer, registered: ReadonlyMap<string, RegisteredTool>, allowed: readonly string[] = SUB_ALLOWED_TOOLS): void {
  for (const [name, tool] of registered) if (!allowed.includes(name)) tool.disable();
  const inner = server.server as unknown as { _requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>> };
  const orig = inner._requestHandlers.get("tools/call");
  server.server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const name = req.params.name;
    if (!allowed.includes(name)) return json({ error: subDeniedMessage(name) }, true);
    if (!orig) return json({ error: subDeniedMessage(name) }, true);
    return (await orig(req, extra)) as ToolResult;
  });
}

// ---- main_conversation ----

export const MAIN_CONVERSATION_DEFAULT_LIMIT = 20;
export const MAIN_CONVERSATION_MAX_LIMIT = 100;
export const MAIN_CONVERSATION_ENTRY_CHARS = 2000;
export const MAIN_CONVERSATION_TOTAL_CHARS = 30000;
const TRUNC_MARK = "…（切った）";

/** 秘密を伏せる（今の redactReason と同じ Bearer の伏せ + 代表的な鍵の形）。改行は保つ。 */
export function maskSecrets(s: string): string {
  return s
    .replace(/(Bearer\s+)\S+/gi, "$1***")
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})/g, "***")
    .replace(/((?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, "$1***");
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}${TRUNC_MARK}` : s);

export interface ConversationSource {
  /** main の会話の頁（conversation-hub の page）。古い → 新しいの順。 */
  page(session: string, cursor: { latest: true } | { before: number }, limit: number): ConversationPage;
}

export interface MainConversationEntry {
  seq: number;
  at: number;
  role: "user" | "cap" | "tool";
  /** user の時の送り手（kind。例 user・peer・temp-chat） */
  from?: string;
  text: string;
  truncated?: true;
}
export interface MainConversationResult {
  session: string;
  /** 待機 / 作業中 / 返事待ち（許可の問いで止まっている）/ 不明 */
  state: "待機" | "作業中" | "返事待ち" | "不明";
  ctxPercent: number | null;
  /** 動いている裏の作業（sub agent・shell・remote の worker）の数。最新の頁の中で started のまま終わっていない task */
  background: number;
  entries: MainConversationEntry[];
  /** もっと古い物が在れば、次の before に渡す seq */
  nextBefore?: number;
  /** 件数・文字数の上限で切った */
  truncated: boolean;
  note?: string;
}

/** 道具の呼び出しの 1 行の要約（名前 + 主な引数 1 つ）。 */
function toolLine(name: string, input: unknown): string {
  let arg = "";
  if (input && typeof input === "object") {
    const r = input as Record<string, unknown>;
    for (const k of ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "text"]) {
      if (typeof r[k] === "string" && r[k] !== "") {
        arg = r[k] as string;
        break;
      }
    }
  }
  return clip(maskSecrets(`${name}${arg ? `: ${arg.replace(/\s+/g, " ")}` : ""}`), 160);
}

const STATE_OF: Record<string, MainConversationResult["state"]> = { idle: "待機", running: "作業中", waiting_ask: "返事待ち", starting: "作業中" };

export function backgroundCount(evs: readonly ConversationEvent[]): number {
  const open = new Set<string>();
  for (const e of evs) {
    if (e.kind !== "task") continue;
    if (e.phase === "notification") open.delete(e.taskId);
    else open.add(e.taskId);
  }
  return open.size;
}

/**
 * 画面の statusOf と同じ読み方。center が出す status は running だけで、turn の終わりは turn_end。
 * 後ろから見て turn_end が先に在れば待機。turn の途中で開いた ask が在れば返事待ち。
 */
export function mainStateOf(evs: readonly ConversationEvent[]): MainConversationResult["state"] {
  const resolved = new Set<string>();
  let state: MainConversationResult["state"] = "不明";
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!;
    if (e.kind === "turn_end") return state !== "不明" ? state : "待機";
    if (e.kind === "ask_resolved") resolved.add(e.askId);
    else if (e.kind === "ask" && !resolved.has(e.askId)) return "返事待ち";
    else if (e.kind === "status" && state === "不明") state = STATE_OF[e.state] ?? "不明";
  }
  return state;
}

export function readMainConversation(src: ConversationSource, session: string, args: { limit?: number; before?: number; kind?: "messages" | "all" }): MainConversationResult {
  const limit = Math.min(Math.max(Math.trunc(args.limit ?? MAIN_CONVERSATION_DEFAULT_LIMIT), 1), MAIN_CONVERSATION_MAX_LIMIT);
  const withTools = args.kind === "all";
  const cursor = args.before !== undefined ? { before: args.before } : { latest: true as const };
  const page = src.page(session, cursor, Math.min(limit * 5, 500));
  const evs: ConversationEvent[] = page.events;

  // 状態・ctx は最新の頁の中の最後の物（続きの頁では出さない = 不明）
  let state: MainConversationResult["state"] = "不明";
  let ctx: number | null = null;
  let background = 0;
  if (args.before === undefined) {
    state = mainStateOf(evs);
    background = backgroundCount(evs);
    for (let i = evs.length - 1; i >= 0 && ctx === null; i--) {
      const e = evs[i]!;
      if (ctx === null && e.kind === "context") ctx = Math.round(e.percentage);
    }
  }

  const all: MainConversationEntry[] = [];
  for (const e of evs) {
    if (e.kind === "user_message") {
      all.push({ seq: e.seq, at: e.at, role: "user", from: e.from.kind, text: e.text.trim() === "" ? IMAGE_ONLY_TEXT : e.text });
    } else if (e.kind === "assistant_block" && e.block === "text" && e.parentToolUseId === undefined && e.text !== "") {
      all.push({ seq: e.seq, at: e.at, role: "cap", text: e.text });
    } else if (withTools && e.kind === "tool_call" && e.parentToolUseId === undefined) {
      all.push({ seq: e.seq, at: e.at, role: "tool", text: toolLine(e.name, e.input) });
    }
  }

  // 新しい方から limit 件、全体の文字数の上限まで
  const picked: MainConversationEntry[] = [];
  let total = 0;
  let truncated = false;
  for (let i = all.length - 1; i >= 0; i--) {
    if (picked.length >= limit) {
      truncated = true;
      break;
    }
    const e = all[i]!;
    let text = maskSecrets(e.text);
    let cut = false;
    if (text.length > MAIN_CONVERSATION_ENTRY_CHARS) {
      text = clip(text, MAIN_CONVERSATION_ENTRY_CHARS);
      cut = true;
    }
    if (total + text.length > MAIN_CONVERSATION_TOTAL_CHARS) {
      truncated = true;
      break;
    }
    total += text.length;
    picked.push({ ...e, text, ...(cut ? { truncated: true as const } : {}) });
  }
  picked.reverse();
  const oldest = picked[0];
  const more = truncated || page.hasOlder;
  return {
    session,
    state,
    ctxPercent: ctx,
    background,
    entries: picked,
    ...(more && oldest ? { nextBefore: oldest.seq } : {}),
    truncated,
    ...(picked.length === 0 ? { note: "会話はまだ無い（または読める範囲に発言が無い）" } : {}),
  };
}

// ---- 登録 ----

export interface SubDeps {
  /** 一時チャットの鍵（`<main>#temp`） */
  key: string;
  conversations?: ConversationSource;
  sendToMain?: Pick<SendToMain, "request">;
}

/** sub だけの道具（main_conversation・send_to_main）を登録する。main = main の session 名。 */
export function registerSubTools(server: McpServer, main: string, deps: SubDeps): void {
  const conv = deps.conversations;
  server.registerTool(
    "main_conversation",
    {
      title: "main の会話の直近を読む",
      description:
        "main の cap の会話の直近を読む（読むだけ）。返り値 { state（待機 / 作業中 / 返事待ち）, ctxPercent, background（動いている裏の作業の数）, entries: [{ seq, at, role: user | cap | tool, text }], nextBefore?, truncated }。limit は既定 20・上限 100、before に nextBefore を渡すと続き、kind は messages（発言だけ・既定）/ all（道具の 1 行の要約も）。1 件 2,000 文字・全体 30,000 文字まで。秘密は伏せる",
      inputSchema: {
        limit: z.number().int().min(1).max(MAIN_CONVERSATION_MAX_LIMIT).optional(),
        before: z.number().int().min(0).optional().describe("この seq より前（nextBefore）"),
        kind: z.enum(["messages", "all"]).optional(),
      },
    },
    (args) => {
      if (!conv) return json({ error: "main の会話を読む経路が無い" }, true);
      try {
        return json(readMainConversation(conv, main, args));
      } catch (e) {
        return json({ error: `main の会話を読めなかった: ${maskSecrets(e instanceof Error ? e.message : String(e))}` }, true);
      }
    },
  );
  const stm = deps.sendToMain;
  server.registerTool(
    "send_to_main",
    {
      title: "main の cap へ送る（利用者の確認つき）",
      description: `利用者が main へ送るよう頼んだ時だけ使う。結果やまとめの本文（最大 ${SEND_TO_MAIN_MAX_CHARS} 文字）を渡すと、画面に送る前の確認が出て、利用者が押すと main の会話へ入る。すぐには送られない。答えは「送った」「利用者が送らなかった」「main が居ない」のどれか。連投しない`,
      inputSchema: { text: z.string().min(1).max(SEND_TO_MAIN_MAX_CHARS) },
    },
    async ({ text }) => {
      if (!stm) return json({ error: "main へ送る経路が無い" }, true);
      const r = await stm.request({ session: main, key: deps.key, text });
      return json(r, r.status === "no_main" || r.status === "rejected");
    },
  );
}
