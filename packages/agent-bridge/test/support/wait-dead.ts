import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

/** /proc/<pid>/stat の状態の 1 文字。無ければ ""。 */
function procState(path: string): string {
  try {
    return readFileSync(path, "utf8").split(") ")[1]?.[0] ?? "";
  } catch {
    return "";
  }
}

/**
 * Linux: leader が Z でも、ほかの thread が残っている間は fd（子の stdin の読み側）は閉じていない
 * （thread を持つ子で、Z を見てすぐ書くと EPIPE にならず書けてしまう）。全 thread が終わるまで「生きている」と見る。
 */
function aliveOnProc(pid: number): boolean {
  let tids: string[];
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch {
    return false; // 回収済み、または thread 一覧がもう無い
  }
  return tids.some((tid) => {
    const s = procState(`/proc/${pid}/task/${tid}/stat`);
    return s !== "" && s !== "Z" && s !== "X";
  });
}

/**
 * 自分の子が終わる（全 thread が終わる = fd は閉じた）まで、event loop を回さずに待つ。
 * 「子は死んだが、exit の知らせはまだ受けていない」境目を決まった形で作る為の物。
 */
export function waitDeadSync(pid: number, ms = 5000): void {
  const end = Date.now() + ms;
  const useProc = existsSync(`/proc/${process.pid}/task`);
  for (;;) {
    if (useProc) {
      if (!aliveOnProc(pid)) return;
      if (Date.now() > end) throw new Error("子が終わらない（thread が残る）");
      continue;
    }
    const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    if (stat === "" || stat.startsWith("Z")) return;
    if (Date.now() > end) throw new Error(`子が終わらない: ${stat}`);
  }
}
