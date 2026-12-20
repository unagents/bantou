import type { RunResult } from "@agent-hand/bantou-agent-runtime";
import type { ClaudeRunResult } from "./claude";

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

/** server → cap（ふつうの agent-messenger の message。meta.protocol は付けない）。返事が要る。 */
export interface CapMessage {
  "session-id": string;
  status: "ask" | "request_approve";
  content: string;
}

/** server → cap（ふつうの agent-messenger の message）。返事は要らない。 */
export interface CapReport {
  status: "success" | "failed";
  content: string;
}

const failed = (content: string): CapReport => ({ status: "failed", content });

/**
 * worker の 1 回の実行の結果から、cap へ返す message を作る。
 * - 最後の result の structured_output と session_id を使う（session-id は message の時だけ付く）。
 * - process が落ちた・最後の出力が無い・structured_output が schema の形でない時は、server が failed を付ける。
 */
export function interpretResult(r: ClaudeRunResult): CapMessage | CapReport {
  if (!r.ok) return failed(`worker が最後の出力を返さずに終わった: ${r.detail}`);
  return interpretStructured(r.structuredOutput, r.sessionId);
}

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

/** 送り手が次に何をすればよいか分かる短い理由（token・path・生の応答の全文は入れない）。 */
export const AGENT_ERROR_TEXT: Record<string, string> = {
  output_invalid: "worker の最後の出力を読み取れなかった。もう一度 launch するか、prompt を短くして試す",
  auth_missing: "認証されていない。server の host でその agent に認証してから、もう一度 launch する",
  permission_denied: "権限が足りず実行できなかった。server の host の権限の設定を確かめる",
  executable_missing: "実行 file が見つからない。server の host に入れてから、もう一度 launch する",
  session_missing: "前の会話が見つからず続けられない。新しく launch し直す",
  timed_out: "時間切れで終わった。作業を小さく分けて、もう一度 launch する",
  crashed: "agent の process が落ちた。もう一度 launch する",
  unsupported_platform: "この host では動かせない plugin",
  provider_error: "provider の error で終わった。時間をおいて、もう一度 launch する",
};

/**
 * pluginId の無い launch / reply（Claude）の結果の文。今までの文（plugin が持つ元の詳しい文・structured_output の無い時の文）をここ 1 か所に持つ。
 * content が文字列でない時などの検査の文は、共有の interpretStructured のまま。
 */
export function interpretClaudeResult(r: RunResult, sessionId: string): CapMessage | CapReport {
  if (r.outcome === "cancelled") return interpretAgentResult(r, sessionId);
  if (r.outcome === "ok") return interpretStructured(r.structuredOutput, sessionId);
  if (r.error?.message === "outputSchema was given but no structuredOutput") return failed("worker の最後の出力に structured_output が無い");
  return failed(`worker が最後の出力を返さずに終わった: ${r.error?.message ?? "不明"}`);
}

/** plugin の 1 run の結果から、cap へ返す message を作る。sessionId は cap が reply に使う id（server が決めた物）。 */
export function interpretAgentResult(r: RunResult, sessionId: string): CapMessage | CapReport {
  if (r.outcome === "cancelled") return failed("worker が止められた");
  if (r.outcome !== "ok") {
    const code = r.error?.code ?? "provider_error";
    return failed(`worker が最後の出力を返さずに終わった: ${AGENT_ERROR_TEXT[code] ?? AGENT_ERROR_TEXT.provider_error}（${code}）`);
  }
  if (r.structuredOutput === undefined) return failed(`worker の最後の出力を読み取れなかった: ${AGENT_ERROR_TEXT.output_invalid}（output_invalid）`);
  return interpretStructured(r.structuredOutput, sessionId);
}
