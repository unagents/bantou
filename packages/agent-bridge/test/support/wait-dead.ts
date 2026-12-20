import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

/**
 * 自分の子が死ぬ（Z・回収済み）まで、event loop を回さずに待つ。待つだけで書かない
 * （子が生きている間に書き続けると、Node は書き込みを列に溜め、死んだ後も列の後ろで true を返し続けるため）。
 * 口が閉じたかどうかは見ない: それは sendUntilFalse が製品の答え（false）で確かめる。上限を過ぎたら投げる。
 */
export function waitDeadSync(pid: number, ms = 5000): void {
  const end = Date.now() + ms;
  const useProc = existsSync(`/proc/${process.pid}/task`);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    if (useProc) {
      let alive = false;
      try {
        // leader が Z でも他の thread が残る間は生きている
        alive = readdirSync(`/proc/${pid}/task`).some((tid) => {
          try {
            const s = readFileSync(`/proc/${pid}/task/${tid}/stat`, "utf8").split(") ")[1]?.[0] ?? "";
            return s !== "" && s !== "Z" && s !== "X";
          } catch {
            return false;
          }
        });
      } catch {
        /* 回収済み */
      }
      if (!alive) return;
    } else {
      const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
      if (stat === "" || stat.startsWith("Z")) return;
    }
    if (Date.now() > end) throw new Error(`子が終わらない（${ms} ms）`);
    Atomics.wait(nap, 0, 0, 2);
  }
}

/**
 * 子が死んだ後、event loop を回さずに（= exit の知らせが届かないまま）送信を繰り返し、上限（ms）までに false に替わる事を見る。
 * 始めの何回かが true でもよい: 子が死んでから OS が子の入力口を閉じるまでの短い間は、書き込みが成功する
 * （Node も bun も。製品の限界）。製品の約束は「いずれ必ず false に替わり、替わった後は false のまま」。
 */
export function sendUntilFalse(send: () => boolean, ms = 2000): { tries: number; elapsedMs: number } {
  const start = Date.now();
  for (let tries = 1; ; tries++) {
    if (!send()) return { tries, elapsedMs: Date.now() - start };
    if (Date.now() - start > ms) throw new Error(`${ms} ms 待っても送信が true のまま（${tries} 回、${Date.now() - start} ms）`);
  }
}
