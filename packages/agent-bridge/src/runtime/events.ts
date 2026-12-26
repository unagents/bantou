/**
 * 会話の event の語彙の正本。center の `conversation/types.ts` はここから再 export する（写しは無い）。
 * 新しい語彙を足す時はここに足す。`RunEnd` だけは契約が要る run の終端（ok / error / cancelled と結果）。
 * browser から読める（node の module を import しない）。
 */
import type { RunErrorCode } from "./errors.ts";

export type ClientRef = { kind: string; id?: string; label?: string };
export type AttachmentRef = { id: string; name?: string; mimeType?: string };

export type UserMessageBody = { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean; undelivered?: boolean };
export type AssistantBlockBody = { kind: "assistant_block"; messageId: string; index: number; block: "text" | "thinking"; text: string; thinkingTokens?: number; parentToolUseId?: string };
export type ToolCallBody = { kind: "tool_call"; toolUseId: string; name: string; input: unknown; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type ToolResultBody = { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; outcome?: "denied" | "interrupted"; backgrounded?: true; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type AskBody = { kind: "ask"; askId: string; type: "permission" | "question" | "plan"; toolName: string; input: unknown; description?: string; suggestions?: unknown; reason?: string | null };
export type AskResolvedBody = { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef };
export type TaskBody = { kind: "task"; taskId: string; phase: "started" | "updated" | "notification"; toolUseId?: string; summary?: string; taskType?: string; backgrounded?: boolean; taskStatus?: string; ownedBySubagent?: true };
export type StatusBody = { kind: "status"; state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error"; permissionMode?: string; model?: string; /** 発言が無いのに相手が自分で始めた turn（plugin が付ける） */ cause?: "output"; /** 表示用の記録（stream の init・permission mode の知らせ）。会話の状態は動かさない（plugin が自分の状態から出す status だけが動かす） */ record?: true; /** record の逆: 会話の状態だけを動かし、画面への記録には入れない（同じ turn の始まりを別の status で知らせる plugin が付ける。同じ内容が 2 つ並ばない様に） */ stateOnly?: true };
export type TurnEndBody = { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string };
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number; windowTokens?: number; model?: string };
/** attempt: reason が restart の時の、何回目の起こし直しか（plugin が起こし直しを持つ為、host はこれで知る） */
export type DividerBody = { kind: "divider"; reason: "resession" | "wake" | "clear" | "compact" | "restart" | "migrated"; attempt?: number };
export type NoticeBody = { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string; toolUseId?: string; agentId?: string };
export type ResyncBody = { kind: "resync"; epoch: string };

export type ConversationEventBody =
  | UserMessageBody | AssistantBlockBody | ToolCallBody | ToolResultBody | AskBody | AskResolvedBody | TaskBody
  | StatusBody | TurnEndBody | ContextBody | DividerBody | NoticeBody | ResyncBody;

export type ConversationEventKind = ConversationEventBody["kind"];

export const CONVERSATION_EVENT_KINDS = [
  "user_message", "assistant_block", "tool_call", "tool_result", "ask", "ask_resolved", "task",
  "status", "turn_end", "context", "divider", "notice", "resync",
] as const satisfies readonly ConversationEventKind[];

export type RunOutcome = "ok" | "error" | "cancelled";
/** 片方だけ分かる時に値を落とさないよう、各項目は null を取れる。両方 null の時は usage を付けない。 */
export type RunUsage = { contextTokens: number | null; contextWindow: number | null };
/** 1 run の結果。終端の event に載る。error の時は `error` が付く。 */
export type RunResult = {
  outcome: RunOutcome;
  /** provider 側の会話の id（次の resumeRef にする） */
  providerSessionId?: string;
  finalText?: string;
  /** outputSchema を渡し、その schema で検証済みの時だけ付く */
  structuredOutput?: unknown;
  usage?: RunUsage;
  durationMs?: number;
  /** 子 process を止めた signal（無ければ null / 省略） */
  signal?: string | null;
  timedOut?: boolean;
  error?: { code: RunErrorCode; message: string };
  /** cancelled の理由（読み手が途中でやめた・close など）。error の時は、止めた後に実行の終了を確認できなかった印 KUROCO_STOP_UNCONFIRMED だけが入る */
  reason?: string;
};
/** 猶予を過ぎても実行の終了を確認できなかった run_end の RunResult.reason に入る固定値（実行が止まった証明ではない。読む側は同じ worker・会話を再利用しない判断に使う）。 */
export const KUROCO_STOP_UNCONFIRMED = "stop_unconfirmed";

/** run の終端。1 run に必ず 1 回（runtime の包みが守る）。seq / at / sessionId は host が付ける。 */
export type RunEnd = {
  kind: "run_end";
  result: RunResult;
  /** plugin が「止められる前に自分で終わりの理由を決めた」印（失敗など）。閉じ始めた後に届いても、guard はこの印がある時だけ理由を cancelled に替えない。 */
  decidedBeforeStop?: true;
};

/**
 * provider 側の会話の id の知らせ（init・/clear・再開で替わる）。対話は run が終わらず RunEnd が使えないので、これで知らせる。
 * hub・画面の語彙（ConversationEventBody）には入れない。host が受けて保存・guard の attach に使い、hub へは流さない。
 */
export type ProviderSessionBody = { kind: "provider_session"; id: string; prev: string | null };

/**
 * 許可の問いを出した所の印。plugin は、問い（deps.approval。`inOrder: true`）を呼ぶ直前に同じ askId で流す。
 * 包みが受け取り、印より前の event を host が読み終えた所で、問いを host に渡す（host の events には出ない）。
 */
export type AskOrderMark = { kind: "ask_order"; askId: string };

/**
 * 送信（send）が、まだ相手へ書かずに相手を待っている間の印（waiting: true で始まり、false で終わる。前の発言の返事・準備・起こし直しを待つ）。
 * 包みは、送信の返事を待つ間の event を返事の後まで溜めるが、この印の間に来た event はその発言が原因ではないので、溜めずに渡す（画面の文が止まらない）。
 * plugin は、発言を相手へ書く前に必ず false を流す。host の events には出ない。
 */
export type SendWaitMark = { kind: "send_wait"; waiting: boolean };

/** plugin が流し、handle.events に出る物（ask_order・send_wait は包みが取る）。 */
export type RuntimeEvent = ConversationEventBody | ProviderSessionBody | AskOrderMark | SendWaitMark | RunEnd;
