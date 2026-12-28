import type { CapMessage, CapReport } from "../types/report";

/**
 * worker の最後の返答の形（claude の --json-schema）。全部必須。
 * lastType: message（返事が要る）は status が ask / request_approve、report（返事は要らない）は success / failed。
 */
export const WORKER_SCHEMA = {
  type: "object",
  properties: {
    lastType: { type: "string", enum: ["message", "report"] },
    status: { type: "string", enum: ["ask", "request_approve", "success", "failed"] },
    content: { type: "string" },
  },
  required: ["lastType", "status", "content"],
  additionalProperties: false,
} as const;

/** --json-schema に渡す文字列。 */
export const WORKER_SCHEMA_JSON = JSON.stringify(WORKER_SCHEMA);

export const failed = (content: string): CapReport => ({ status: "failed", content });

/** structured_output（schema の形）から cap へ返す message を作る。claude と plugin の両方が使う。 */
export function interpretStructured(o: unknown, sessionId: string): CapMessage | CapReport {
  if (typeof o !== "object" || o === null || Array.isArray(o)) {
    return failed("worker の最後の出力に structured_output が無い");
  }
  const { lastType, status, content } = o as Record<string, unknown>;
  if (typeof content !== "string") return failed("worker の最後の出力の content が文字列でない");
  if (lastType === "message" && (status === "ask" || status === "request_approve")) {
    return { "session-id": sessionId, status, content };
  }
  if (lastType === "report" && (status === "success" || status === "failed")) {
    return { status, content };
  }
  return failed(`worker の最後の出力の lastType / status の組が不正: lastType=${String(lastType)} status=${String(status)}`);
}
