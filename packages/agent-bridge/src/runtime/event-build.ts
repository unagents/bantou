/**
 * 会話の event を組み立てる共通の部分（claude・codex・jai の正規化器が使う）。#198。
 * package.json の exports と runtime/index.ts には出さない（この package の中だけで使う）。
 * provider の行・通知の読み取りは各 plugin の正規化器に残す。ここが持つのは event の形だけ:
 *   - at・sessionId の付与（ev）
 *   - 道具の入力・結果の切り詰めと truncated・originalBytes の付与（toolCall・toolResult）
 *   - notice の組み立てと本文の長さ（notice）
 *   - 進行中の文の差分の形（partial）
 */
import type { ConversationEventBody, ToolCallBody, ToolResultBody } from "./events.ts";
import { truncateLarge, type PartialEvent, type UnsequencedEvent } from "./normalize.ts";

/** notice の本文として残す先頭の長さ（文字） */
export const NOTICE_TEXT_MAX = 512;

export type EventOutput = { type: "event"; event: UnsequencedEvent };
export type PartialOutput = { type: "partial"; partial: PartialEvent };

/** tool_call の材料（input は切り詰める前の物） */
export type ToolCallFields = Omit<ToolCallBody, "kind" | "truncated" | "originalBytes">;
/** tool_result の材料（content は切り詰める前の物） */
export type ToolResultFields = Omit<ToolResultBody, "kind" | "truncated" | "originalBytes">;

export type EventBuilderOptions = {
  now: () => number;
  /** 今の session の id（claude は行で替わるので、呼ぶ度に読む） */
  sessionId: () => string;
  /** notice の本文をこの長さで切る。無ければ切らない（呼ぶ側が切る） */
  noticeTextMax?: number;
};

export type EventBuilder = {
  ev(body: ConversationEventBody): EventOutput;
  notice(level: "info" | "warn" | "error", code: string, text: string): EventOutput;
  toolCall(fields: ToolCallFields): EventOutput;
  toolResult(fields: ToolResultFields): EventOutput;
  partial(messageId: string, index: number, textDelta: string, thinking?: boolean): PartialOutput;
};

export function createEventBuilder(options: EventBuilderOptions): EventBuilder {
  const { now, sessionId, noticeTextMax } = options;
  const ev = (body: ConversationEventBody): EventOutput => ({ type: "event", event: { ...body, at: now(), sessionId: sessionId() } as UnsequencedEvent });
  const cut = (t: { truncated?: true; originalBytes?: number }) => (t.truncated ? { truncated: true, originalBytes: t.originalBytes } : {});
  return {
    ev,
    notice: (level, code, text) => ev({ kind: "notice", level, code, text: noticeTextMax !== undefined ? text.slice(0, noticeTextMax) : text }),
    toolCall(f) {
      const t = truncateLarge(f.input);
      return ev({
        kind: "tool_call",
        toolUseId: f.toolUseId,
        name: f.name,
        input: t.value,
        ...(f.parentToolUseId !== undefined ? { parentToolUseId: f.parentToolUseId } : {}),
        ...cut(t),
      });
    },
    toolResult(f) {
      const t = truncateLarge(f.content);
      return ev({
        kind: "tool_result",
        toolUseId: f.toolUseId,
        content: t.value,
        isError: f.isError,
        ...(f.outcome !== undefined ? { outcome: f.outcome } : {}),
        ...(f.backgrounded !== undefined ? { backgrounded: f.backgrounded } : {}),
        ...(f.parentToolUseId !== undefined ? { parentToolUseId: f.parentToolUseId } : {}),
        ...cut(t),
      });
    },
    partial: (messageId, index, textDelta, thinking = false) => ({
      type: "partial",
      partial: { kind: "partial", sessionId: sessionId(), messageId, index, textDelta, ...(thinking ? { thinking: true } : {}) },
    }),
  };
}
