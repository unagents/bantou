/**
 * 「前の位置から続きを読む」読み手が、同じ file か、消えて作り直された別の file かを見分ける共通の部品。
 * inode は、消して作り直すと同じ番号が再び割り当たる事があり、size も作り直した方が大きい事が在る。なので、
 * 読んだ時の (dev, ino) と先頭の byte を覚えておき、次に読む時に照らす。照らすのは先頭の小さな固定の長さだけ。
 */
import { closeSync, openSync, readSync, fstatSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";

/** 既定の、覚える先頭の byte 数。 */
export const DEFAULT_HEAD_BYTES = 64;

/** 読んだ時の file の印。 */
export interface FileMark {
  dev: number;
  ino: number;
  /** 先頭の byte（最大 headBytes）。 */
  head: Buffer;
}

/** 今の file（stat の結果）。 */
export interface FileNow {
  dev: number;
  ino: number;
  size: number;
}

/** 先頭の byte を読む（size が小さければ size 分だけ）。 */
export async function readHead(fh: FileHandle, size: number, headBytes = DEFAULT_HEAD_BYTES): Promise<Buffer> {
  const buf = Buffer.alloc(Math.min(headBytes, size));
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
  return buf.subarray(0, bytesRead);
}

/** readHead の同期版。 */
export function readHeadSync(fd: number, size: number, headBytes = DEFAULT_HEAD_BYTES): Buffer {
  const buf = Buffer.alloc(Math.min(headBytes, size));
  const n = readSync(fd, buf, 0, buf.length, 0);
  return buf.subarray(0, n);
}

/** path の今の印と大きさ（同期）。読めなければ null。 */
export function markSync(path: string, headBytes = DEFAULT_HEAD_BYTES): (FileMark & { size: number }) | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const st = fstatSync(fd);
    return { dev: st.dev, ino: st.ino, size: st.size, head: readHeadSync(fd, st.size, headBytes) };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * 前に読んだ file（prev。offset まで読んだ）と今の file が、別の物か。
 * inode・dev が違う / 前の位置より小さい / 先頭の byte が違う、のどれか。prev が無ければ false（初めて読む）。
 */
export function wasReplaced(prev: FileMark | null, now: FileNow, offset: number, nowHead: Buffer): boolean {
  if (!prev) return false;
  return now.ino !== prev.ino || now.dev !== prev.dev || now.size < offset || !nowHead.subarray(0, prev.head.length).equals(prev.head);
}
