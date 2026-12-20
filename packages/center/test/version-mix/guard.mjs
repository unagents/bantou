// 偽の CLI が自分で終わるための物。上限の時間（既定 3 分）だけで終わる。timer は unref（本来の終わりを妨げない）。
// 親の終わりでは終わらない: 「Server を止めても worker（CLI）が残り、次の Server が引き継ぐ・片付ける」という製品の設計の場面を、test が壊さない為。
// 残った物の後始末は台（rig.ts）が、起こした Server の group と、0.13.0 の state に書かれた番号で行う。
setTimeout(() => process.exit(0), Number(process.env.FAKE_MAX_MS ?? 180_000)).unref();
// 起きた時に、自分の番号と起動時刻（/proc の token）を、台の置き場の file（FAKE_PIDS）に 1 行足す。台は終わりに、この file に在って token が一致する物だけを止める（rig.ts）。
import { appendFileSync as __a, readFileSync as __r } from "node:fs";
if (process.env.FAKE_PIDS && !process.argv.includes("--version")) {
  try { const t = __r("/proc/self/stat", "utf8"); __a(process.env.FAKE_PIDS, `${process.pid} ${t.slice(t.lastIndexOf(")") + 2).split(" ")[19]}\n`); } catch { /* /proc が無い（macOS）: 台は止められない */ }
}
