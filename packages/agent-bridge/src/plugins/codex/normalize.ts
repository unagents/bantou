/**
 * codex app-server（0.177.4）の通知 → 会話の event（docs/design/conversation-view.md 5 節）。計画の単位 X2。
 *
 * field 名は `codex app-server generate-ts`（0.177.4）の ThreadItem・ThreadTokenUsage・ErrorNotification(TurnError)・PermissionsRequestApprovalResponse・ToolRequestUserInputResponse と突き合わせ済み。
 * 口: `createCodexNormalizer()` の `push({ method, params })` が `NormalizedOutput[]` を返す（claude の normalize.ts と同じ形）。
 *
 * 通知 → event:
 *   turn/started                         → status running
 *   turn/completed                       → turn_end（turn.status completed = success / interrupted / failed = error。reason = turn.error.message）
 *   item/started commandExecution 等      → tool_call（実行中を先に出す。toolUseId = item.id）
 *   item/completed agentMessage          → assistant_block text（messageId = item.id、index 0）
 *   item/completed reasoning             → assistant_block thinking（text = summary だけ。content の本文は出さない）
 *   item/completed commandExecution      → tool_call（started が無かった時だけ）+ tool_result（aggregatedOutput・exitCode。64 KiB 超は切り詰め）
 *   item/completed fileChange            → tool_call（Edit、changes の path と diff）+ tool_result（status）
 *   item/completed mcpToolCall           → tool_call（mcp__server__tool、arguments）+ tool_result（result / error）
 *   item/completed webSearch             → tool_call（WebSearch、query）+ tool_result（空）
 *   item/completed plan                  → notice（info, code plan、本文の先頭 512 文字）
 *   item/completed userMessage           → 出さない（発言は center が送る時に user_message を作る。echo を拾うと二重）
 *   item/completed 未知の type            → notice（info, code unknown_item）
 *   item/agentMessage/delta              → partial（messageId = itemId、index 0）。completed で消える
 *   item/reasoning/summaryTextDelta 等    → 出さない（thinking の本文は partial にしない）
 *   thread/tokenUsage/updated            → context（total.totalTokens / modelContextWindow）
 *   error（codexErrorInfo unauthorized か、やり直さない HTTP 401）  → notice（error, code auth_required）。他の error → notice（error / willRetry なら warn, code codex_error）
 *   account/updated                      → notice（info, code account_updated）
 *   thread/started 等、既知で表示に要らない物 → 出さない
 *   未知の通知                            → notice（info, code unknown_notification, 本文は method + params の先頭 512 文字）
 *
 * 許可の request → ask の中身（`codexRequestToAsk`）、broker の返事 → codex の答え（`askReplyToCodex`）。
 * 古い形（applyPatchApproval・execCommandApproval）は ask にせず、常に拒む答えを返す（`LEGACY_APPROVAL_METHODS`）。
 */

import { truncateLarge, type UnsequencedEvent } from "../../runtime/normalize.ts";
import type { AskBody, ConversationEventBody } from "../../runtime/events.ts";
import { SERVER_REQUEST_METHODS, NOTIFICATION_METHODS } from "./app-server-types.js";

export type PartialEvent = { kind: "partial"; sessionId: string; messageId: string; index: number; textDelta: string; thinking?: boolean };
export type NormalizedOutput = { type: "event"; event: UnsequencedEvent } | { type: "partial"; partial: PartialEvent };
/** 許可の問いへの返事（center の AskReply と同じ形）。 */
export type AskReply =
  | { decision: "allow"; remember?: boolean; updatedInput?: Record<string, unknown> }
  | { decision: "deny"; message?: string }
  | { decision: "answer"; answers: Record<string, string | readonly string[]> };
const answerLabels = (v: string | readonly string[]): string[] => (typeof v === "string" ? [v] : [...v]);

const NOTICE_TEXT_MAX = 512;
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const head = (s: string) => s.slice(0, NOTICE_TEXT_MAX);
const safeJson = (v: unknown) => {
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return String(v);
  }
};

/** 表示に要らない既知の通知（notice にしない）。 */
const IGNORED_METHODS = new Set<string>([
  NOTIFICATION_METHODS.threadStarted,
  "thread/status/changed",
  "thread/name/updated",
  "turn/diff/updated",
  "turn/plan/updated",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta",
  "item/plan/delta",
  "item/mcpToolCall/progress",
  "serverRequest/resolved",
  "account/rateLimits/updated",
  "mcpServer/startupStatus/updated",
]);

/**
 * codexErrorInfo の中の HTTP の状態（`{ httpConnectionFailed: { httpStatusCode: 401 } }` の形）。無ければ undefined。
 * codex 0.174.0 は、無効な API key・ログイン無しを "unauthorized" でなくこの形で知らせる（実測。やり直しの間は responseStreamDisconnected で willRetry: true）。
 */
function httpStatusOf(info: unknown): number | undefined {
  if (!isRec(info)) return undefined;
  for (const v of Object.values(info)) if (isRec(v) && typeof v.httpStatusCode === "number") return v.httpStatusCode;
  return undefined;
}

/** codexErrorInfo → 認証が要る（unauthorized か HTTP 401。willRetry の間の 401 は除く）。認証の error の判定はここだけ。 */
export function isAuthError(info: unknown, willRetry = false): boolean {
  if (info === "unauthorized") return true;
  if (!isRec(info)) return false;
  if ("unauthorized" in info) return true;
  return !willRetry && httpStatusOf(info) === 401;
}

export type CodexNotification = { method: string; params?: unknown };

/**
 * 子の thread（subagent）の知らせのうち、親の物として扱うと取り違える物（turn の始まり・終わり = 親の状態、使用量 = 親の context）。
 * 子の知らせは親と同じ口に来る。文・道具の枠・知らせは、今までどおり会話に出す。
 */
const OWN_ONLY_METHODS = new Set<string>([NOTIFICATION_METHODS.turnStarted, NOTIFICATION_METHODS.turnCompleted, NOTIFICATION_METHODS.tokenUsageUpdated]);
/** ほかの thread の知らせか。threadId の無い知らせ（古い Codex）と、自分の thread が決まる前の知らせは、自分の物と見る */
export const isOtherThread = (params: unknown, own: string | null | undefined): boolean => {
  const id = isRec(params) ? params.threadId : undefined;
  return typeof id === "string" && !!own && id !== own;
};
export const isOwnOnly = (method: string): boolean => OWN_ONLY_METHODS.has(method);

export type CodexNormalizerOptions = { now?: () => number; sessionId: string };

export type CodexNormalizer = {
  push(n: CodexNotification): NormalizedOutput[];
  /** 今の進行中の文（latest の頁に付ける用） */
  partials(): PartialEvent[];
};

/** item → tool_call の name と input。tool でない item は undefined。 */
function toolCallOf(item: Rec): { name: string; input: unknown } | undefined {
  switch (item.type) {
    case "commandExecution":
      return { name: "Bash", input: { command: item.command, cwd: item.cwd } };
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return {
        name: "Edit",
        input: { changes: changes.map((c) => (isRec(c) ? { path: c.path, kind: c.kind, diff: c.diff } : c)) },
      };
    }
    case "mcpToolCall":
      return { name: `mcp__${str(item.server) ?? "unknown"}__${str(item.tool) ?? "unknown"}`, input: item.arguments ?? {} };
    case "webSearch":
      return { name: "WebSearch", input: { query: item.query } };
    default:
      return undefined;
  }
}

/** item → tool_result の content と isError。 */
function toolResultOf(item: Rec): { content: unknown; isError: boolean } {
  const failed = item.status === "failed" || item.status === "declined";
  switch (item.type) {
    case "commandExecution": {
      const exitCode = num(item.exitCode);
      return { content: { output: str(item.aggregatedOutput) ?? "", exitCode: exitCode ?? null }, isError: failed || (exitCode !== undefined && exitCode !== 0) };
    }
    case "fileChange":
      return { content: { status: item.status ?? null }, isError: failed };
    case "mcpToolCall":
      return { content: item.error != null ? item.error : (item.result ?? null), isError: failed || item.error != null };
    default:
      return { content: "", isError: failed };
  }
}

export function createCodexNormalizer(options: CodexNormalizerOptions): CodexNormalizer {
  const now = options.now ?? Date.now;
  const sessionId = options.sessionId;
  const startedTools = new Set<string>();
  const partials = new Map<string, PartialEvent>();

  const ev = (body: ConversationEventBody): NormalizedOutput => ({ type: "event", event: { ...body, at: now(), sessionId } as UnsequencedEvent });
  const notice = (level: "info" | "warn" | "error", code: string, text: string): NormalizedOutput => ev({ kind: "notice", level, code, text: head(text) });

  function toolCallEvent(id: string, call: { name: string; input: unknown }): NormalizedOutput {
    const t = truncateLarge(call.input);
    return ev({ kind: "tool_call", toolUseId: id, name: call.name, input: t.value, ...(t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {}) });
  }

  function itemStarted(item: Rec): NormalizedOutput[] {
    const id = str(item.id);
    const call = toolCallOf(item);
    if (!id || !call || startedTools.has(id)) return [];
    startedTools.add(id);
    return [toolCallEvent(id, call)];
  }

  function itemCompleted(item: Rec): NormalizedOutput[] {
    const id = str(item.id) ?? "";
    switch (item.type) {
      case "userMessage":
        return [];
      case "agentMessage":
        partials.delete(id);
        return [ev({ kind: "assistant_block", messageId: id, index: 0, block: "text", text: str(item.text) ?? "" })];
      case "reasoning": {
        partials.delete(id);
        const summary = Array.isArray(item.summary) ? item.summary.filter((s): s is string => typeof s === "string").join("\n") : "";
        return [ev({ kind: "assistant_block", messageId: id, index: 0, block: "thinking", text: summary })];
      }
      case "plan":
        return [notice("info", "plan", str(item.text) ?? safeJson(item))];
      default: {
        const call = toolCallOf(item);
        // 未知の item は type の名前だけを出す（中身は設定の path や認証の状態を含み得て、全部の購読者に配られる）
        if (!call) return [notice("info", "unknown_item", `item ${String(item.type)}`)];
        const out: NormalizedOutput[] = [];
        if (!startedTools.has(id)) out.push(toolCallEvent(id, call));
        startedTools.delete(id);
        const r = toolResultOf(item);
        const t = truncateLarge(r.content);
        out.push(ev({ kind: "tool_result", toolUseId: id, content: t.value, isError: r.isError, ...(t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {}) }));
        return out;
      }
    }
  }

  function push(n: CodexNotification): NormalizedOutput[] {
    const p = isRec(n.params) ? n.params : {};
    switch (n.method) {
      case NOTIFICATION_METHODS.turnStarted:
        return [ev({ kind: "status", state: "running" })];
      case NOTIFICATION_METHODS.turnCompleted: {
        partials.clear();
        const turn = isRec(p.turn) ? p.turn : {};
        const result = turn.status === "interrupted" ? "interrupted" : turn.status === "failed" ? "error" : "success";
        const reason = isRec(turn.error) ? str(turn.error.message) : undefined;
        return [ev({ kind: "turn_end", result, ...(reason ? { reason } : {}) })];
      }
      case NOTIFICATION_METHODS.itemStarted:
        return isRec(p.item) ? itemStarted(p.item) : [];
      case NOTIFICATION_METHODS.itemCompleted:
        return isRec(p.item) ? itemCompleted(p.item) : [];
      case NOTIFICATION_METHODS.agentMessageDelta: {
        const itemId = str(p.itemId);
        const delta = str(p.delta);
        if (!itemId || delta === undefined) return [];
        const prev = partials.get(itemId);
        partials.set(itemId, { kind: "partial", sessionId, messageId: itemId, index: 0, textDelta: (prev?.textDelta ?? "") + delta });
        return [{ type: "partial", partial: { kind: "partial", sessionId, messageId: itemId, index: 0, textDelta: delta } }];
      }
      case NOTIFICATION_METHODS.tokenUsageUpdated: {
        const usage = isRec(p.tokenUsage) ? p.tokenUsage : {};
        const total = isRec(usage.total) ? num(usage.total.totalTokens) : undefined;
        if (total === undefined) return [];
        const window = num(usage.modelContextWindow);
        const percentage = window && window > 0 ? Math.round((total / window) * 1000) / 10 : 0;
        return [ev({ kind: "context", totalTokens: total, percentage, ...(window !== undefined ? { windowTokens: window } : {}) })];
      }
      case NOTIFICATION_METHODS.error: {
        const err = isRec(p.error) ? p.error : {};
        const info = err.codexErrorInfo;
        const message = str(err.message) ?? safeJson(p);
        if (isAuthError(info, p.willRetry === true)) return [notice("error", "auth_required", message)];
        return [notice(p.willRetry === true ? "warn" : "error", "codex_error", message)];
      }
      case NOTIFICATION_METHODS.accountUpdated:
        return [notice("info", "account_updated", `account: ${str(p.authMode) ?? safeJson(p)}`)];
      default:
        if (IGNORED_METHODS.has(n.method)) return [];
        // 未知の通知は method の名前だけ（params は設定の path や認証の状態を含み得て、全部の購読者に配られる）
        return [notice("info", "unknown_notification", n.method)];
    }
  }

  return { push, partials: () => [...partials.values()] };
}

// ---------------------------------------------------------------------------
// 許可の request ⇄ ask
// ---------------------------------------------------------------------------

/** 古い形の許可の request（ask にせず、常に拒む）。 */
export const LEGACY_APPROVAL_METHODS = new Set<string>(["applyPatchApproval", "execCommandApproval"]);

/** 古い形への答え（ReviewDecision の拒否 = "denied"）。 */
export const LEGACY_DECLINE_REPLY = { result: { decision: "denied" } } as const;

export type CodexAskContent = Omit<AskBody, "kind" | "askId">;

/** server → client の許可の request → ask の中身。ask にしない method（古い形・未知）は undefined。 */
export function codexRequestToAsk(method: string, params: unknown): CodexAskContent | undefined {
  const p = isRec(params) ? params : {};
  const reason = str(p.reason);
  const desc = reason ? { description: reason } : {};
  switch (method) {
    case SERVER_REQUEST_METHODS.commandExecutionApproval:
      return {
        type: "permission",
        toolName: "Bash",
        input: { command: p.command, cwd: p.cwd, itemId: p.itemId },
        ...desc,
        ...(p.proposedExecpolicyAmendment != null ? { suggestions: { execpolicyAmendment: p.proposedExecpolicyAmendment } } : {}),
      };
    case SERVER_REQUEST_METHODS.fileChangeApproval:
      return { type: "permission", toolName: "Edit", input: { itemId: p.itemId, grantRoot: p.grantRoot }, ...desc };
    case SERVER_REQUEST_METHODS.permissionsApproval:
      return { type: "permission", toolName: "Permissions", input: { itemId: p.itemId, permissions: p.permissions }, ...desc };
    case SERVER_REQUEST_METHODS.toolRequestUserInput:
      return { type: "question", toolName: "AskUserQuestion", input: { itemId: p.itemId, questions: p.questions }, ...desc };
    default:
      return undefined;
  }
}

/** broker の返事（undefined = 取り消し）→ codex の request への答えの result。 */
export function askReplyToCodex(method: string, reply: AskReply | undefined, params?: unknown): unknown {
  if (LEGACY_APPROVAL_METHODS.has(method)) return LEGACY_DECLINE_REPLY.result;
  const p = isRec(params) ? params : {};
  switch (method) {
    case SERVER_REQUEST_METHODS.commandExecutionApproval:
    case SERVER_REQUEST_METHODS.fileChangeApproval:
      if (!reply) return { decision: "cancel" };
      if (reply.decision === "allow") return { decision: reply.remember ? "acceptForSession" : "accept" };
      return { decision: "decline" };
    case SERVER_REQUEST_METHODS.permissionsApproval:
      // 許すなら求められた permissions をそのまま与える（remember = session の間）。拒否・取り消しは空
      if (reply?.decision === "allow") return { permissions: p.permissions ?? {}, scope: reply.remember ? "session" : "turn" };
      return { permissions: {}, scope: "turn" };
    case SERVER_REQUEST_METHODS.toolRequestUserInput: {
      // answers は「問いの id → 答え」。答えが問いの文で来ても id に引き直す
      const answers: Record<string, { answers: string[] }> = {};
      if (reply?.decision === "answer") {
        const questions = Array.isArray(p.questions) ? p.questions.filter(isRec) : [];
        for (const [key, value] of Object.entries(reply.answers)) {
          const q = questions.find((q) => q.id === key || q.question === key);
          answers[str(q?.id) ?? key] = { answers: answerLabels(value) };
        }
      }
      return { answers };
    }
    default:
      return undefined;
  }
}
