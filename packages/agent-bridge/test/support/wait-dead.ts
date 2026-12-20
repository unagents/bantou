import { spawnSync } from "node:child_process";

/**
 * 自分の子が終わる（zombie になる = fd は閉じた）まで、event loop を回さずに待つ。
 * 「子は死んだが、exit の知らせはまだ受けていない」境目を決まった形で作る為の物。
 */
export function waitDeadSync(pid: number, ms = 5000): void {
  const end = Date.now() + ms;
  for (;;) {
    const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    if (stat === "" || stat.startsWith("Z")) return;
    if (Date.now() > end) throw new Error(`子が終わらない: ${stat}`);
  }
}
