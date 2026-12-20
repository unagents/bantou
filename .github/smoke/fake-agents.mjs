// 偽の claude・codex を作る（本物へ問い合わせない）: node の関数。bin dir に実行 file を置く。
// 起動のたびに <counts>/<name> に 1 行足す。<counts>/gate の file ができるまで終わらない（FAKE_GATE が在る時）。
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RESULT = JSON.stringify({ lastType: "report", status: "success", content: "DONE" });

export function makeFakeAgents(bin, counts) {
  // 偽の claude は node 製（PATH には node の dir しか無い。公開 runner では dirname・date・sleep が PATH に無く、sh の版は 8ms で落ちた）。
  // 終わる条件は、gate が開いた・台が終わった（gate の dir が無い）・上限の時間、だけ。終わる時は理由を <counts>/claude.log に 1 行残す。
  const claude = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const counts = ${JSON.stringify(counts)};
const selfStart = () => { try { const t = fs.readFileSync("/proc/self/stat", "utf8"); return t.slice(t.lastIndexOf(")") + 2).split(" ")[19]; } catch { return ""; } };
if (process.argv[2] === "--version") { console.log("2.0.0 (fake)"); process.exit(0); }
fs.appendFileSync(counts + "/claude", "run\\n");
fs.appendFileSync(counts + "/claude.pid", process.pid + " " + selfStart() + "\\n"); // 起きた時に自分の番号と起動時刻を書く（台が後始末で、この番号だけを止める）
const gate = process.env.FAKE_GATE;
const note = (m) => { try { fs.appendFileSync(counts + "/claude.log", Date.now() + " pid=" + process.pid + " ppid=" + process.ppid + " " + m + "\\n"); } catch {} };
for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(sig, () => { note("信号 " + sig); process.exit(1); });
process.on("uncaughtException", (e) => { note("例外 " + (e && e.stack || e)); process.exit(1); });
process.stdin.on("error", () => {}); process.stdout.on("error", (e) => note("stdout の失敗 " + e.code));
process.stdin.resume(); // stdin が先に閉じても、gate が開くまで残る（読み捨てる）
note("起動 gate=" + (gate ? "有" : "無") + " cwd=" + process.cwd());
const finish = () => {
  note("gate が開いた");
  process.stdout.write(${JSON.stringify(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: "00000000-0000-4000-8000-000000000001", structured_output: JSON.parse(RESULT) }))} + "\\n", () => { note("結果を出した"); process.exit(0); });
};
if (!gate) { note("gate なし: すぐ返す"); finish(); } else {
  note("待ちに入った");
  const limit = Date.now() + 120000;
  const tick = () => {
    if (fs.existsSync(gate)) return finish();
    if (!fs.existsSync(path.dirname(gate))) { note("台が終わった（gate の dir が無い）"); process.exit(1); }
    if (Date.now() > limit) { note("上限の時間（120s）"); process.exit(1); }
    setTimeout(tick, 50);
  };
  tick();
}
`;
  const codex = `#!${process.execPath}
const fs = require("node:fs");
const counts = ${JSON.stringify(counts)};
const selfStart = () => { try { const t = fs.readFileSync("/proc/self/stat", "utf8"); return t.slice(t.lastIndexOf(")") + 2).split(" ")[19]; } catch { return ""; } };
if (process.argv[2] === "--version") { console.log("codex-cli 0.200.0"); process.exit(0); }
fs.appendFileSync(counts + "/codex", "run\\n");
fs.appendFileSync(counts + "/codex.pid", process.pid + " " + selfStart() + "\\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let buf = "";
process.stdin.setEncoding("utf8").on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "initialize") send({ id: m.id, result: { userAgent: "fake" } });
    else if (m.method === "thread/start" || m.method === "thread/resume") send({ id: m.id, result: { thread: { id: "t-1" } } });
    else if (m.method === "turn/start") {
      send({ id: m.id, result: { turn: { id: "u-1" } } });
      const fin = () => {
        send({ method: "item/completed", params: { threadId: "t-1", turnId: "u-1", item: { type: "agentMessage", id: "i-1", text: ${JSON.stringify(RESULT)} } } });
        send({ method: "turn/completed", params: { threadId: "t-1", turn: { id: "u-1", status: "completed" } } });
      };
      const wait = () => { const g = process.env.FAKE_GATE; if (!g || fs.existsSync(g)) return fin(); if (!fs.existsSync(require("node:path").dirname(g))) process.exit(1); setTimeout(wait, 50); };
      wait();
    } else send({ id: m.id, result: {} });
  }
});
`;
  for (const [n, body] of [["claude", claude], ["codex", codex]]) {
    writeFileSync(join(bin, n), body);
    chmodSync(join(bin, n), 0o755);
  }
}
