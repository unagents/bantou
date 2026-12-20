// 旧版混在の test の後始末: 印（台の置き場の path）を環境変数か引数に持つ process だけを、番号を指して止める。印の無い同じ名前の process（ほかの worker の Server・偽の CLI）には触らない。
// Server は別の process group で偽の CLI を起こすので、group を掃くだけでは残る。
import { readFileSync, readdirSync } from "node:fs";

/** 印を含む process の番号（自分と親は除く）。 */
export function findMarked(marker) {
  if (!marker || marker.length < 8) throw new Error("印が短すぎる（他の process を巻き込む）");
  const out = [];
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    const pid = Number(d);
    if (pid === process.pid || pid === process.ppid) continue;
    try {
      const s = readFileSync(`/proc/${d}/environ`, "latin1") + readFileSync(`/proc/${d}/cmdline`, "latin1");
      if (s.includes(marker)) out.push(pid);
    } catch { /* 消えた・読めない（他の user の物は読めず、印も無い） */ }
  }
  return out;
}
/** 印の process を SIGKILL。止めた番号を返す。 */
export function sweepMarked(marker) {
  const pids = findMarked(marker);
  for (const p of pids) { try { process.kill(p, "SIGKILL"); } catch { /* もう無い */ } }
  return pids;
}
