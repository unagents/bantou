import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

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
 * 子の stdin（fd 0）の pipe の印（"pipe:[inode]"）。子が生きている間に取る（死んだ後は読めない）。
 * /proc が無い所（macOS）・読めない時は null。
 */
export function stdinPipeOf(pid: number): string | null {
  try {
    const l = readlinkSync(`/proc/${pid}/fd/0`);
    return l.startsWith("pipe:") ? l : null;
  } catch {
    return null;
  }
}

/** その pipe の「読み側」を開いている process の pid（親の書き側は O_WRONLY なので数えない）。 */
function pipeReaders(pipe: string): string[] {
  const found: string[] = [];
  let pids: string[];
  try {
    pids = readdirSync("/proc").filter((n) => /^\d+$/.test(n));
  } catch {
    return found;
  }
  for (const p of pids) {
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${p}/fd`);
    } catch {
      continue; // 終わった・見えない
    }
    for (const fd of fds) {
      try {
        if (readlinkSync(`/proc/${p}/fd/${fd}`) !== pipe) continue;
        const flags = /^flags:\s*(\d+)/m.exec(readFileSync(`/proc/${p}/fdinfo/${fd}`, "utf8"))?.[1];
        if (flags !== undefined && (parseInt(flags, 8) & 3) === 0) found.push(`${p}`);
      } catch {
        /* 閉じた */
      }
    }
  }
  return found;
}

/**
 * 自分の子が終わり、その stdin の読み側を持つ process が 1 つも無くなる（= 書けば必ず EPIPE）まで、
 * event loop を回さずに待つ。固定の時間は待たず、上限（ms）を過ぎたら残りを文に出して投げる。
 * stdinPipe: 子が生きている間に stdinPipeOf で取った印。/proc が無い所では子の終わりだけを見る。
 * 「子は死んだが、exit の知らせはまだ受けていない」境目を決まった形で作る為の物。
 */
export function waitDeadSync(pid: number, ms = 5000, stdinPipe: string | null = null): void {
  const end = Date.now() + ms;
  const useProc = existsSync(`/proc/${process.pid}/task`);
  for (;;) {
    if (useProc) {
      const threads = aliveOnProc(pid);
      const readers = threads || !stdinPipe ? [] : pipeReaders(stdinPipe);
      if (!threads && readers.length === 0) return;
      if (Date.now() > end) throw new Error(threads ? "子が終わらない（thread が残る）" : `子は終わったが、stdin の読み側を持つ process が残る: pid ${readers.join(",")}（${stdinPipe}）`);
      continue;
    }
    const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    if (stat === "" || stat.startsWith("Z")) return;
    if (Date.now() > end) throw new Error(`子が終わらない: ${stat}`);
  }
}
