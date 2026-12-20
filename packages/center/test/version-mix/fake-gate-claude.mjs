#!/usr/bin/env node
// AP14-7 用の偽の claude（本物へは問い合わせない）。呼ばれた CLI の名前・引数・時刻を FAKE_LOG に足し、FAKE_GATE の file ができるまで終わらない。
import { appendFileSync, existsSync } from "node:fs";
// 能力の確かめ（--version）には答えて終わる。記録に足さない（起動の回数に混ぜない）。これが無いと claude の能力が出ず、claude を選べない
if (process.argv.includes("--version")) { console.log("2.0.0 (fake)"); process.exit(0); }
appendFileSync(process.env.FAKE_LOG, `${Date.now()} claude ${JSON.stringify(process.argv.slice(2)).slice(0, 160)}\n`);
process.stdin.resume();
const t = setInterval(() => {
  if (!existsSync(process.env.FAKE_GATE)) return;
  clearInterval(t);
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: "00000000-0000-4000-8000-000000000001", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 }, structured_output: { lastType: "report", status: "success", content: "claude done" } }));
  process.exit(0);
}, 100);
