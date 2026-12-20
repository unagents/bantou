/**
 * 会話の表示（docs/design/conversation-view.md）の型。計画の単位 B1。
 *
 * 2 つの層:
 *   1. `ConversationEvent` = center が client に配る会話の event（設計 3.1【決定】）。buffer（3.4.5）に入るのは確定の物だけ。
 *      進行中の文 `PartialEvent` は live だけで buffer に入れない。
 *   2. `StreamLine` = claude の `--output-format stream-json` が stdout に書く 1 行（JSON）。
 *      claude の版の上げで形が変わり得る（設計 1 の 18）ので緩く持つ。知らない type・subtype の行も落とさず
 *      `UnknownStreamLine` として持てる（normalize は `notice` で素通しする。設計 2.1）。
 *
 * ここは型だけ。実行時の値は小さな見分けの関数（`classifyStreamLine` 等）だけを置く。
 */

/** 誰からの発言・返事か（desktop / web / 統括 / center 自身）。 */
export type ClientRef = {
  /** client の種類。今の client の識別（client-identity.ts）に合わせて緩い文字列で持つ */
  kind: string;
  /** client の id（端末ごと）。center 自身の発言（起動の指示・リセッション等）では無い */
  id?: string;
  /** 画面に出す名前 */
  label?: string;
};

/** 発言に付けた添付（attachToSession が返す id）。 */
export type AttachmentRef = {
  id: string;
  name?: string;
  mimeType?: string;
};

/** 全 event に共通の頭。`seq` は session ごと・center の起動ごとに 1 から（設計 3.1、S5）。 */
export type ConversationEventHead = {
  seq: number;
  /** 起きた時刻（epoch ms） */
  at: number;
  /** claude の session_id */
  sessionId: string;
};

/** 文が空の発言（画像だけ）を、表示・記録の側で出す時の文。event の text 自体は空のまま。 */
export const IMAGE_ONLY_TEXT = "（画像）";
export function userMessageDisplayText(text: string): string {
  return text.trim() === "" ? IMAGE_ONLY_TEXT : text;
}

export type UserMessageBody = { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean; /** 再起動で claude に届かなかった発言（起こし直しの履歴にだけ付く） */ undelivered?: boolean };
export type AssistantBlockBody = {
  kind: "assistant_block";
  messageId: string;
  index: number;
  block: "text" | "thinking";
  /** thinking は空（本文は来ない。設計 1 の 16） */
  text: string;
  thinkingTokens?: number;
  parentToolUseId?: string;
};
/** `truncated` の時 `originalBytes` = 切り詰める前の大きさ（JSON の UTF-8 の byte。設計 3.4.5） */
export type ToolCallBody = { kind: "tool_call"; toolUseId: string; name: string; input: unknown; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
/**
 * outcome は道具が失敗した訳でない時だけ付く: denied = 許可されなかった、interrupted = 利用者の中断・再起動で止まった（どちらも isError は true のまま。本当の失敗・成功では付かない）。
 * backgrounded は「background で起動した」知らせの結果（作業はまだ続く）。終わりは同じ toolUseId の task の phase "notification"。
 */
export type ToolResultBody = { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; outcome?: "denied" | "interrupted"; backgrounded?: true; parentToolUseId?: string; truncated?: boolean; originalBytes?: number };
export type AskBody = {
  kind: "ask";
  askId: string;
  type: "permission" | "question" | "plan";
  toolName: string;
  input: unknown;
  description?: string;
  suggestions?: unknown;
  /** center の関門（一時チャット）が聞く理由の短い文。無ければ null。古い画面は無視する */
  reason?: string | null;
};
export type AskResolvedBody = { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef };
/** taskId は task_id（無ければ tool_use_id）。toolUseId は task を起こした親の tool_use の id（task_updated は覚えた対応で埋める）。 */
export type TaskBody = {
  kind: "task";
  taskId: string;
  phase: "started" | "updated" | "notification";
  toolUseId?: string;
  summary?: string;
  /** claude の task_type（"local_agent" = subagent、"local_bash" = shell 等）。古い claude には無い */
  taskType?: string;
  /** false = 前景（本体の turn が待っている）、true = background。updated の true は途中で background に移った印。古い claude には無い */
  backgrounded?: boolean;
  /** 終わり方（phase "notification" だけ）。claude の status のまま: "completed" / "failed"（0 以外の終了）/ "stopped"（中断・停止） */
  taskStatus?: string;
  /** subagent の中で起きた task */
  ownedBySubagent?: true;
};
export type StatusBody = {
  kind: "status";
  state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error";
  permissionMode?: string;
  model?: string;
};
export type TurnEndBody = { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string };
/** windowTokens・model は分かる時だけ（B10。claude の get_context_usage、codex の modelContextWindow） */
export type ContextBody = { kind: "context"; totalTokens: number; percentage: number; windowTokens?: number; model?: string };
export type DividerBody = { kind: "divider"; reason: "resession" | "wake" | "clear" | "compact" | "restart" | "migrated" };
/** login 切れ = code "auth_required" */
export type NoticeBody = { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string; /** permission_check_status だけ: 判定中の道具の id と、subagent の中なら agent の id（古い event には無い） */ toolUseId?: string; agentId?: string };
/** client は覚えている分を捨て latest の頁から取り直す（S4・S5）。`epoch` は今の center の起動の印 */
export type ResyncBody = { kind: "resync"; epoch: string };

export type ConversationEventBody =
  | UserMessageBody
  | AssistantBlockBody
  | ToolCallBody
  | ToolResultBody
  | AskBody
  | AskResolvedBody
  | TaskBody
  | StatusBody
  | TurnEndBody
  | ContextBody
  | DividerBody
  | NoticeBody
  | ResyncBody;

/** center が buffer に入れ、client に配る会話の event（設計 3.1）。 */
export type ConversationEvent = ConversationEventHead & ConversationEventBody;

export type ConversationEventKind = ConversationEventBody["kind"];

/** kind から event の型を引く。 */
export type ConversationEventOf<K extends ConversationEventKind> = ConversationEventHead & Extract<ConversationEventBody, { kind: K }>;

/** 全 kind の一覧（実行時の確かめ・GraphQL の enum の元）。型の一覧と食い違えば typecheck で落ちる。 */
export const CONVERSATION_EVENT_KINDS = [
  "user_message",
  "assistant_block",
  "tool_call",
  "tool_result",
  "ask",
  "ask_resolved",
  "task",
  "status",
  "turn_end",
  "context",
  "divider",
  "notice",
  "resync",
] as const satisfies readonly ConversationEventKind[];

// 一覧の漏れを型で検める（kind を足して一覧に足し忘れると、ここが never でなくなり落ちる）
type _MissingKinds = Exclude<ConversationEventKind, (typeof CONVERSATION_EVENT_KINDS)[number]>;
const _kindsComplete: [_MissingKinds] extends [never] ? true : false = true;
void _kindsComplete;

/** 進行中の block の文。live だけ配り、buffer に入れない（seq を持たない）。 */
export type PartialEvent = { kind: "partial"; sessionId: string; messageId: string; index: number; textDelta: string; /** 思考の途中（文は空。画面は「考え中」を出す）。同じ messageId:index の assistant_block（thinking）で消える。 */ thinking?: boolean };

/** center の起動ごとの印（起動の時刻 + 乱数の短い文字列）。頁と resync に付ける（S5）。 */
export type ConversationEpoch = string;

/** 頁の問い合わせの答え（設計 3.2 の ConversationPage の center の側の形）。 */
export type ConversationPage = {
  /** 古い → 新しい の順 */
  events: ConversationEvent[];
  /** この頁の一番古い seq。events が空なら null */
  oldestSeq: number | null;
  /** 問い合わせた時点の最新の seq。buffer が空なら 0 */
  headSeq: number;
  epoch: ConversationEpoch;
  hasOlder: boolean;
  truncatedBefore: boolean;
  /** 進行中の block の今の姿（latest の頁だけ） */
  partial: PartialEvent[];
};

// ---------------------------------------------------------------------------
// claude の stream-json の行（緩く）
// ---------------------------------------------------------------------------

/** 知らない field も落とさず持つ為の印。 */
type Loose = { [key: string]: unknown };

/** message.content の 1 block（text / thinking / tool_use / tool_result / image / 知らない物）。 */
export type StreamContentBlock =
  | ({ type: "text"; text: string } & Loose)
  | ({ type: "thinking"; thinking?: string; signature?: string } & Loose)
  | ({ type: "tool_use"; id: string; name: string; input: unknown } & Loose)
  | ({ type: "tool_result"; tool_use_id: string; content?: unknown; is_error?: boolean } & Loose)
  | ({ type: "image"; source: unknown } & Loose)
  | ({ type: string } & Loose);

export type StreamMessage = {
  id?: string;
  role?: string;
  model?: string;
  content?: string | StreamContentBlock[];
  stop_reason?: string | null;
  usage?: unknown;
} & Loose;

/** type "system"（init・thinking_tokens・task_started / task_updated / task_notification・permission_denied・hook の event 等）。subtype は緩い文字列。 */
export type StreamSystemLine = { type: "system"; subtype: string; session_id?: string; uuid?: string } & Loose;

/** type "assistant"（content の block 単位で来る。設計 1 の 16）。login 切れは `error: "authentication_failed"`。 */
export type StreamAssistantLine = {
  type: "assistant";
  message: StreamMessage;
  parent_tool_use_id?: string | null;
  session_id?: string;
  uuid?: string;
  error?: string;
} & Loose;

/** type "user"（道具の結果・発言の echo）。 */
export type StreamUserLine = {
  type: "user";
  message: StreamMessage;
  parent_tool_use_id?: string | null;
  session_id?: string;
  uuid?: string;
} & Loose;

/** type "result"（turn の終わり）。subtype は success / error_during_execution / error_max_turns 等。 */
export type StreamResultLine = {
  type: "result";
  subtype: string;
  is_error?: boolean;
  result?: string;
  terminal_reason?: string;
  session_id?: string;
  duration_ms?: number;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: unknown;
} & Loose;

/** type "stream_event"（--include-partial-messages の部分。event は Anthropic API の stream の event をそのまま）。 */
export type StreamPartialLine = {
  type: "stream_event";
  event: { type: string; index?: number; delta?: { type: string; text?: string; [key: string]: unknown }; [key: string]: unknown };
  parent_tool_use_id?: string | null;
  session_id?: string;
  uuid?: string;
} & Loose;

/** claude → center の control_request（can_use_tool 等）。request の subtype は緩い文字列。 */
export type StreamControlRequestLine = {
  type: "control_request";
  request_id: string;
  request: { subtype: string } & Loose;
} & Loose;

/** center が書いた control_request への答え。success / error（unsupported_request を含む）。 */
export type StreamControlResponseLine = {
  type: "control_response";
  response: { subtype: string; request_id: string; response?: unknown; error?: string } & Loose;
} & Loose;

/** claude が待っていた control_request を取り消した（can_use_tool の取り消し等）。 */
export type StreamControlCancelLine = { type: "control_cancel_request"; request_id: string } & Loose;

/** 知らない type の行（落とさず持つ）。`type` が無い行もここ。 */
export type UnknownStreamLine = { type?: unknown } & Loose;

/** stdout の 1 行を JSON にした物。見分けは `classifyStreamLine` で行う（type が string なので型だけでは絞れない）。 */
export type StreamLine =
  | StreamSystemLine
  | StreamAssistantLine
  | StreamUserLine
  | StreamResultLine
  | StreamPartialLine
  | StreamControlRequestLine
  | StreamControlResponseLine
  | StreamControlCancelLine
  | UnknownStreamLine;

/** 見分けた行。`kind: "unknown"` は知らない type・形の崩れた行（中身はそのまま `line` に残す）。 */
export type ClassifiedStreamLine =
  | { kind: "system"; line: StreamSystemLine }
  | { kind: "assistant"; line: StreamAssistantLine }
  | { kind: "user"; line: StreamUserLine }
  | { kind: "result"; line: StreamResultLine }
  | { kind: "stream_event"; line: StreamPartialLine }
  | { kind: "control_request"; line: StreamControlRequestLine }
  | { kind: "control_response"; line: StreamControlResponseLine }
  | { kind: "control_cancel_request"; line: StreamControlCancelLine }
  | { kind: "unknown"; line: UnknownStreamLine };

const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string";

/**
 * JSON にした 1 行を見分ける。知っている type でも要の field が欠けていれば `unknown` にする（投げない・落とさない）。
 * 配列・null・数など object でない物も `unknown`（line は `{ type: undefined, value }` に包む）。
 */
export function classifyStreamLine(value: unknown): ClassifiedStreamLine {
  if (!isObject(value)) return { kind: "unknown", line: { type: undefined, value } };
  switch (value.type) {
    case "system":
      if (isString(value.subtype)) return { kind: "system", line: value as StreamSystemLine };
      break;
    case "assistant":
      if (isObject(value.message)) return { kind: "assistant", line: value as StreamAssistantLine };
      break;
    case "user":
      if (isObject(value.message)) return { kind: "user", line: value as StreamUserLine };
      break;
    case "result":
      if (isString(value.subtype)) return { kind: "result", line: value as StreamResultLine };
      break;
    case "stream_event":
      if (isObject(value.event) && isString(value.event.type)) return { kind: "stream_event", line: value as StreamPartialLine };
      break;
    case "control_request":
      if (isString(value.request_id) && isObject(value.request) && isString(value.request.subtype))
        return { kind: "control_request", line: value as StreamControlRequestLine };
      break;
    case "control_response":
      if (isObject(value.response) && isString(value.response.subtype) && isString(value.response.request_id))
        return { kind: "control_response", line: value as StreamControlResponseLine };
      break;
    case "control_cancel_request":
      if (isString(value.request_id)) return { kind: "control_cancel_request", line: value as StreamControlCancelLine };
      break;
  }
  return { kind: "unknown", line: value as UnknownStreamLine };
}

/** stdout の 1 行（文字列）を JSON にして見分ける。JSON でない行は undefined（呼び元が notice にする）。 */
export function parseStreamLine(text: string): ClassifiedStreamLine | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  try {
    return classifyStreamLine(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}
