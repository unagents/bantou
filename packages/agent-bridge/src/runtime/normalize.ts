import type { ConversationEventBody } from "./events.ts";

/** seq を振る前の event（claude・codex・jai の正規化器が共通で返す形）。 */
export type UnsequencedEvent = ConversationEventBody & { at: number; sessionId: string };

/** これを越えたら切り詰める（設計 3.4.5） */
export const TRUNCATE_OVER_BYTES = 64 * 1024;
/** 切り詰めた時に残す先頭 */
export const TRUNCATE_KEEP_BYTES = 16 * 1024;

/** 大きければ先頭 16 KiB の文字列にする。文字列はそのまま、他は JSON にして測る。 */
export function truncateLarge(value: unknown): { value: unknown; truncated?: true; originalBytes?: number } {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= TRUNCATE_OVER_BYTES) return { value };
  // UTF-8 の途中で切らない（切れた尾の文字は toString で U+FFFD になるので落とす）
  let head = Buffer.from(text, "utf8").subarray(0, TRUNCATE_KEEP_BYTES).toString("utf8");
  if (head.endsWith("�")) head = head.replace(/�+$/, "");
  return { value: head, truncated: true, originalBytes: bytes };
}

/** 進行中の block の文の差分（live だけ。buffer に入れない）。center の PartialEvent と同じ形。 */
export type PartialEvent = { kind: "partial"; sessionId: string; messageId: string; index: number; textDelta: string; thinking?: boolean };

/** 正規化器が返す物（確定の event か、進行中の差分）。 */
export type NormalizedOutput = { type: "event"; event: UnsequencedEvent } | { type: "partial"; partial: PartialEvent };
