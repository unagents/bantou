/**
 * claude の stream の session の context の使用量を control の get_context_usage で取る（計画の単位 B10）。
 * statusLine は `-p` で呼ばれず、result.usage は turn の合計で context の使用量でないため、turn の終わり（result）の後に 1 回だけ聞く。
 * 答えは会話の context の event（hub）にする。今の usage の AgentEvent へは agent-events の橋が context の event から作る
 * （codex の thread/tokenUsage/updated の context の event と同じ道）。
 *
 * 方針:
 *   - 呼ぶ時機: afterTurn()（supervisor が result の行の後に呼ぶ）。turn 中には呼ばない。
 *   - 遅れた答え: 最後に呼んだ物の答えだけ採る（前の呼びの答えが後から来たら捨てる）。答えを待つ間に次の turn が
 *     始まっても、その答えは前の turn の終わりの値として採る（turn の状態には触らない）。
 *   - unsupported: 以後呼ばない。timeout・exited・error 等は投げずに捨て、次の turn の終わりにまた呼ぶ。
 */
import type { ControlResult } from "./control-channel.ts";
import type { ContextBody } from "@agent-hand/bantou-agent-runtime";

export interface ContextPollOptions {
  request: (subtype: string) => Promise<ControlResult>;
  onContext: (body: ContextBody) => void;
  log?: (msg: string) => void;
}

export interface ContextPoll {
  /** turn の終わり（result）の後に呼ぶ。答えを待たない。 */
  afterTurn(): void;
  /** process を起こし直した等。待っている答えを捨てる（unsupported の印は残す）。 */
  reset(): void;
  readonly disabled: boolean;
  /** 答えを待っている呼びの数（test 用） */
  readonly inflight: number;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** get_context_usage の答えを context の event の中身にする。totalTokens が無ければ null。 */
export function parseContextUsage(r: unknown): ContextBody | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  const total = num(o.totalTokens);
  if (total === undefined) return null;
  const window = num(o.maxTokens) ?? num(o.rawMaxTokens) ?? num(o.contextWindow);
  const pct = num(o.percentage) ?? (window && window > 0 ? Math.round((total / window) * 1000) / 10 : 0);
  const model = typeof o.model === "string" && o.model ? o.model : undefined;
  return { kind: "context", totalTokens: total, percentage: pct, ...(window !== undefined ? { windowTokens: window } : {}), ...(model ? { model } : {}) };
}

export function createContextPoll(o: ContextPollOptions): ContextPoll {
  const log = o.log ?? (() => {});
  let disabled = false;
  let seq = 0;
  let inflight = 0;
  return {
    afterTurn() {
      if (disabled) return;
      const my = ++seq;
      inflight++;
      void o
        .request("get_context_usage")
        .then((r) => {
          if (!r.ok) {
            if (r.kind === "unsupported") {
              disabled = true;
              log("context-poll: get_context_usage は unsupported。以後呼ばない");
            }
            return;
          }
          if (my !== seq) return; // 後の呼びが在る。古い答えは捨てる
          const body = parseContextUsage(r.response);
          if (body) o.onContext(body);
        })
        .catch(() => {})
        .finally(() => {
          inflight--;
        });
    },
    reset() {
      seq++;
    },
    get disabled() {
      return disabled;
    },
    get inflight() {
      return inflight;
    },
  };
}
