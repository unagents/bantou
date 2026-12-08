/**
 * 前の会話（別の会話で起き直した時の、知らせを渡した会話）の記録を読み、知らせの行と、その turn の終わり方を返す。
 * 読み手（signals）は今の会話の行しか持たないので、file を直接読む。
 */
import { readFile } from "node:fs/promises";
import { parseRolloutLine } from "./rollout.js";

/** found = 渡した時刻以後に同じ本文の利用者の行が在る。end = その行の後の最初の turn の終わり（open = 終わりの行が無い）。 */
export type PastNoticeTurn = { found: false } | { found: true; end: "complete" | "aborted" | "open"; endAt: number | null };

/** 記録の file を読む。読めない時は投げる（「無い」と区別する）。 */
export async function readPastNoticeTurn(path: string, text: string, sentAt: number): Promise<PastNoticeTurn> {
  const body = await readFile(path, "utf8");
  const t = text.trim();
  let found = false;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    const r = parseRolloutLine(line);
    const f = r?.fact;
    if (!f) continue;
    if (!found) {
      if (f.type === "user-message" && f.text.trim() === t && (r!.at === null || r!.at >= sentAt)) found = true;
      continue;
    }
    if (f.type === "turn-ended") return { found: true, end: f.outcome === "aborted" ? "aborted" : "complete", endAt: r!.at };
  }
  return found ? { found: true, end: "open", endAt: null } : { found: false };
}

/** 前の会話の中断の時刻が、停止の依頼のこの時間より前なら利用者の中断。これより近い・後なら停止で切れた物（失わない側）。 */
export const ABORT_STOP_MARGIN_MS = 2000;

/**
 * 前の会話の turn の終わり方から、別の会話で起きた時の扱いを決める。純粋。
 * complete → delivered。終わりの行が無い → resend（停止・center が落ちて切れた）。
 * aborted → 停止の依頼（stopAt）の ABORT_STOP_MARGIN_MS より前なら利用者の中断 = delivered。近い・後・中断の時刻が分からない → resend。停止の時刻が無い → delivered（利用者の中断）。
 */
export function classifyPastNotice(r: PastNoticeTurn, stopAt: number | undefined): "delivered" | "resend" | "missing" {
  if (!r.found) return "missing";
  if (r.end === "complete") return "delivered";
  if (r.end === "open") return "resend";
  if (stopAt !== undefined && (r.endAt === null || r.endAt >= stopAt - ABORT_STOP_MARGIN_MS)) return "resend";
  return "delivered";
}
