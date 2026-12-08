/**
 * 前の会話（別の会話で起き直した時の、知らせを渡した会話）の記録を読み、知らせの行と、その turn の終わり方を返す。
 * 読み手（signals）は今の会話の行しか持たないので、file を直接読む。
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseRolloutLine } from "./rollout.js";

/** found = 渡した時刻以後に同じ本文の利用者の行が在る。end = その行の後の最初の turn の終わり（open = 終わりの行が無い）。startAt = その利用者の行の時刻（分からなければ null）。 */
export type PastNoticeTurn = { found: false } | { found: true; end: "complete" | "aborted" | "open"; endAt: number | null; startAt?: number | null };

/**
 * 記録の file を先頭から 1 行ずつ読み、each に渡す（each が true を返したら読むのをやめる）。
 * 少しずつ読む（大きい file でも event loop を長く塞がない）。読めない時は投げる。
 */
export async function scanRolloutLines(path: string, each: (r: NonNullable<ReturnType<typeof parseRolloutLine>>) => boolean): Promise<void> {
  const stream = createReadStream(path, { encoding: "utf8", highWaterMark: 64 * 1024 });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      const r = parseRolloutLine(line);
      if (r && each(r)) break;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

/** 記録の file から、sentAt 以後の、本文が text の利用者の行の時刻を全部返す（時刻の無い行は sentAt とみなす）。読めない時は投げる。 */
export async function findNoticeRows(path: string, text: string, sentAt: number): Promise<number[]> {
  const t = text.trim();
  const out: number[] = [];
  await scanRolloutLines(path, (r) => {
    const f = r.fact;
    if (f?.type === "user-message" && f.text.trim() === t && (r.at === null || r.at >= sentAt)) out.push(r.at ?? sentAt);
    return false;
  });
  return out;
}

/** 記録の file を読む。読めない時は投げる（「無い」と区別する）。 */
export async function readPastNoticeTurn(path: string, text: string, sentAt: number): Promise<PastNoticeTurn> {
  const t = text.trim();
  let found = false;
  let startAt: number | null = null;
  let result: PastNoticeTurn | null = null;
  await scanRolloutLines(path, (r) => {
    const f = r.fact;
    if (!f) return false;
    if (!found) {
      if (f.type === "user-message" && f.text.trim() === t && (r.at === null || r.at >= sentAt)) {
        found = true;
        startAt = r.at;
      }
      return false;
    }
    if (f.type === "turn-ended") {
      result = { found: true, end: f.outcome === "aborted" ? "aborted" : "complete", endAt: r.at, startAt };
      return true;
    }
    return false;
  });
  if (result) return result;
  return found ? { found: true, end: "open", endAt: null, startAt } : { found: false };
}

/** 前の会話の中断の時刻が、停止の依頼のこの時間より前なら利用者の中断。これより近い・後なら停止で切れた物（失わない側）。 */
export const ABORT_STOP_MARGIN_MS = 2000;

/**
 * 前の会話の turn の終わり方から、別の会話で起きた時の扱いを決める。純粋。
 * complete → delivered。終わりの行が無い → resend（停止・center が落ちて切れた）。
 * aborted → 停止の依頼（stopAt）の ABORT_STOP_MARGIN_MS より前なら利用者の中断 = delivered。近い・後・中断の時刻が分からない → resend。停止の時刻が無い → delivered（利用者の中断）。
 * bootAt（その session の今の process の起動の時刻）が在り、turn の始まりがそれ以後: 終わりの行が無ければ running（動いている。切れた物ではない）。
 * 待機中になっても終わりの行が無い running は、呼び手が切れた物（resend）として扱う。
 * 前の起動の停止の時刻（bootAt より前）は、この turn の中断の判定に使わない。
 */
export function classifyPastNotice(r: PastNoticeTurn, stopAt: number | undefined, bootAt?: number): "delivered" | "resend" | "missing" | "running" {
  if (!r.found) return "missing";
  if (r.end === "complete") return "delivered";
  const afterBoot = bootAt !== undefined && typeof r.startAt === "number" && r.startAt >= bootAt;
  if (r.end === "open") return afterBoot ? "running" : "resend";
  if (afterBoot && stopAt !== undefined && stopAt < bootAt) stopAt = undefined;
  if (stopAt !== undefined && (r.endAt === null || r.endAt >= stopAt - ABORT_STOP_MARGIN_MS)) return "resend";
  return "delivered";
}
