// 問いの 3 種と確定の表示の芯（設計 6・7.1、計画 UI4）。Vue を import しない（test で単独に動かす）。
import type { AskBody, AskReply, AskResolvedBody, ClientRef } from "../types/conversation";

export type AskKind = "permission" | "question" | "plan" | "send_to_main";

/** 描く種類。type を正とし、古い形でも道具の名前で分ける。 */
export function askKindOf(ask: Pick<AskBody, "type" | "toolName">): AskKind {
  if (ask.type === "question" || ask.toolName === "AskUserQuestion") return "question";
  if (ask.type === "plan" || ask.toolName === "ExitPlanMode") return "plan";
  if ((ask.type as string) === "send_to_main" || ask.toolName === "send_to_main") return "send_to_main";
  return "permission";
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** center の関門（信頼 / 持ち主）の文。関門でなければ null。関門には「今後も許可」を出さない。 */
export interface AskGate {
  kind: "trust" | "owner";
  title: string;
  allowLabel: string;
  denyLabel: string;
}

export function gateOf(ask: Pick<AskBody, "toolName" | "input">): AskGate | null {
  const input = rec(ask.input);
  if (ask.toolName === "center:trust_folder") {
    return { kind: "trust", title: `このフォルダを信頼するか: ${String(input.path ?? "")}`, allowLabel: "信頼する", denyLabel: "やめる" };
  }
  if (ask.toolName === "center:session_owner") {
    return { kind: "owner", title: "別の account の会話。続けるか", allowLabel: "続ける", denyLabel: "やめる" };
  }
  return null;
}

/** 「今後も許可」の釦の文（7.1: cwd の .claude/settings.local.json に書く）。 */
export const REMEMBER_LABEL = "今後も許可（この dir の設定に書く）";

// ---- 返事の形 ----

export type PermissionChoice = "allow" | "deny" | "always";

/** permission の返事。deny の理由は任意（空なら付けない）。 */
export function permissionReply(choice: PermissionChoice, message?: string): AskReply {
  if (choice === "always") return { decision: "allow", remember: true };
  if (choice === "allow") return { decision: "allow" };
  const m = message?.trim();
  return m ? { decision: "deny", message: m } : { decision: "deny" };
}

/** plan の返事: 承認 = allow、差し戻し = deny（理由を任意で）。 */
export function planReply(approve: boolean, message?: string): AskReply {
  return permissionReply(approve ? "allow" : "deny", message);
}

export interface AskOption {
  label: string;
  description?: string;
}
export interface AskQuestionItem {
  question: string;
  header?: string;
  options: AskOption[];
  multiSelect: boolean;
}

/** AskUserQuestion の input.questions を読む（形の崩れた物は捨てる）。 */
export function questionsOf(input: unknown): AskQuestionItem[] {
  const qs = rec(input).questions;
  if (!Array.isArray(qs)) return [];
  const out: AskQuestionItem[] = [];
  for (const q of qs) {
    const r = rec(q);
    if (typeof r.question !== "string") continue;
    const options = (Array.isArray(r.options) ? r.options : [])
      .map((o) => rec(o))
      .filter((o) => typeof o.label === "string")
      .map((o) => ({ label: String(o.label), ...(typeof o.description === "string" ? { description: o.description } : {}) }));
    out.push({ question: r.question, ...(typeof r.header === "string" ? { header: r.header } : {}), options, multiSelect: r.multiSelect === true });
  }
  return out;
}

/** 選んだ物を 1 つ足す / 外す。単一選択なら置き換える。 */
export function toggleChoice(current: readonly string[], label: string, multiSelect: boolean): string[] {
  if (!multiSelect) return [label];
  return current.includes(label) ? current.filter((l) => l !== label) : [...current, label];
}

/** 全ての質問に 1 つ以上選んだか。 */
export function questionsComplete(questions: readonly AskQuestionItem[], picked: readonly (readonly string[])[]): boolean {
  return questions.length > 0 && questions.every((_, i) => (picked[i]?.length ?? 0) > 0);
}

/**
 * question の返事: answers = 質問の文 → 選んだ label の配列（単一選択も 1 つの配列）。
 * agent ごとの形への写し（claude: "a, b" の文字列、codex: 配列のまま）は center がする。
 */
export function questionReply(questions: readonly AskQuestionItem[], picked: readonly (readonly string[])[]): AskReply {
  const answers: Record<string, string[]> = {};
  questions.forEach((q, i) => {
    const p = picked[i] ?? [];
    if (p.length > 0) answers[q.question] = [...p];
  });
  return { decision: "answer", answers };
}

/** 答えを送った後、ask_resolved が届くまで釦を押せなくしておくか（ok で届いた時だけ。断られた・在らない時は押し直せる）。 */
export function awaitsResolvedAfter(result: string): boolean {
  return result === "ok";
}

/** 釦を押せない状態（送っている・ok で ask_resolved 待ち・確定済み）。 */
export function askBusyOf(o: { sending: boolean; awaiting: boolean; done: boolean }): boolean {
  return o.sending || o.awaiting || o.done;
}

// ---- 確定の表示 ----

/** 誰が（desktop / web / claude / center、他は label か kind）。 */
export function whoOf(by: ClientRef | null | undefined): string {
  if (!by) return "誰か";
  switch (by.kind) {
    case "desktop":
      return "desktop";
    case "web":
      return "web";
    case "claude":
      return "claude";
    case "center":
      return "center";
    default:
      return by.label ?? by.kind;
  }
}

/** 何を（許可 / 拒否 / 回答 / 取り消し。plan は 承認 / 差し戻し）。 */
export function whatOf(decision: AskResolvedBody["decision"], kind?: AskKind): string {
  if (kind === "plan" && decision === "allow") return "承認";
  if (kind === "plan" && decision === "deny") return "差し戻し";
  return { allow: "許可", deny: "拒否", answered: "回答", cancelled: "取り消し" }[decision];
}

/** 確定の 1 行: 「web が 許可」「claude が 取り消し」。 */
export function resolvedLineOf(r: Pick<AskResolvedBody, "decision" | "by">, kind?: AskKind): string {
  return `${whoOf(r.by)} が ${whatOf(r.decision, kind)}`;
}

/** 自分の答えが already_resolved だった時: 「先に <誰> が <何> と答えた」。 */
export function conflictLineOf(c: Pick<AskResolvedBody, "decision" | "by">, kind?: AskKind): string {
  return `先に ${whoOf(c.by)} が ${whatOf(c.decision, kind)} と答えた`;
}

/** 切った時の印: 「…（残り n 文字）」。全文を見ずに許可する形にしない。 */
function cutMark(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…（残り ${s.length - max} 文字）` : s;
}

/** 入力の要約（permission の欄。上限を超えた時は残りの文字数つきの印を付ける）。 */
export function askInputSummaryOf(input: unknown, max = 20000): string {
  const r = rec(input);
  for (const k of ["command", "file_path", "path", "url", "pattern", "description"]) {
    if (typeof r[k] === "string" && r[k]) return cutMark(String(r[k]), max);
  }
  let s: string;
  try {
    s = typeof input === "string" ? input : JSON.stringify(input) ?? "";
  } catch {
    s = String(input);
  }
  return cutMark(s, max);
}

// ---- main へ送る確認（一時チャットの send_to_main） ----

export const MAIN_PREFIX = "[一時チャットより]";

/** 送る文の全文（input.text。無ければ空）。 */
export function sendToMainTextOf(input: unknown): string {
  const t = rec(input).text;
  return typeof t === "string" ? t : "";
}

export type SendToMainState = "pending" | "sent" | "queued" | "declined" | "failed";

/** card の状態。決まった後は 1 つの文で示し、釦は戻さない。reason は送れなかった理由（center が返した時）。 */
export function sendToMainStateOf(o: { decision?: AskResolvedBody["decision"] | null; queued?: boolean }): SendToMainState {
  if (!o.decision) return "pending";
  if (o.decision === "allow") return o.queued ? "queued" : "sent";
  if (o.decision === "deny") return "declined";
  return "failed";
}

/** 閉じた理由（center が足した resolution）。古い center・不明なら null */
export function sendToMainLineOf(state: SendToMainState, reason?: string | null, resolution?: string | null): string {
  if (state === "failed" && !reason) {
    if (resolution === "expired") return "送りませんでした（5 分以内に答えなかったので期限切れです）";
    if (resolution === "closed") return "送りませんでした（一時チャットが閉じました）";
    if (resolution === "failed") return "送れませんでした（main が止まっています）";
  }
  switch (state) {
    case "sent":
      return "main に送りました";
    case "queued":
      return "main の順番待ちに入れました";
    case "declined":
      return "送りませんでした";
    case "failed":
      return reason ? `送れませんでした: ${reason}` : "送れませんでした（期限切れ、または main が止まっています）";
    default:
      return "";
  }
}

/** main の会話の「一時チャットから」の発言か。 */
export const isTempChatFrom = (from: { kind: string } | null | undefined): boolean => from?.kind === "temp-chat";

/** 本文の頭の `[一時チャットより]`（と改行）を画面では出さない。 */
export function stripTempPrefix(text: string): string {
  return text.startsWith(MAIN_PREFIX) ? text.slice(MAIN_PREFIX.length).replace(/^\r?\n/, "") : text;
}
