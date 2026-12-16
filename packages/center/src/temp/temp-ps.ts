/**
 * 孤児掃除の道具（ps で見る。Mac には /proc が無い）。reapStaleTemps（temp-registry.ts）の deps.inspect / deps.signal に渡す。
 * 止めてよいかの決めは reapStaleTemps が持つ: 自分の state dir の記録に在る pid で、引数の `--session-id <記録の id>` と起動時刻が合う物だけ。
 */
import { execFileSync } from "node:child_process";
import type { ProcInspect } from "./temp-registry.js";

const ps = (pid: number, col: string): string | undefined => {
  if (!Number.isInteger(pid) || pid <= 1) return undefined;
  try {
    const out = execFileSync("ps", ["-o", `${col}=`, "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C" } }).trim();
    return out === "" ? undefined : out;
  } catch {
    return undefined; // 居ない（ps は居ないと exit 1）
  }
};

/** 引数は空白で分ける（session id・flag に空白は無い。値に空白が在る引数は、見分けに使わない物なので崩れてよい）。 */
export function psInspect(pid: number): ProcInspect | undefined {
  const args = ps(pid, "args");
  if (args === undefined) return undefined;
  const startTime = ps(pid, "lstart");
  return { args: args.split(/\s+/), ...(startTime ? { startTime } : {}) };
}

/** 起動時刻の印（記録する時に使う。inspect と同じ形）。 */
export const psStartTime = (pid: number): string | undefined => ps(pid, "lstart");

/** 子の process group へ送る。group が無ければ pid 単独。 */
export function psSignal(pid: number, sig: "SIGTERM" | "SIGKILL"): void {
  if (!Number.isInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, sig);
  } catch {
    process.kill(pid, sig);
  }
}
