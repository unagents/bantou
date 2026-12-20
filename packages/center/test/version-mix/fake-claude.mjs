#!/usr/bin/env node
// 旧版混在の test 用の偽の claude（本物へは問い合わせない）。動きは FAKE_CTL の file の 1 行目で決める:
//   chain = 1 回目に質問・2 回目に承認の依頼・3 回目以後に report / ok = 毎回 report / hang = 終わらない / gate:<file> = <file> ができるまで待ってから report
// 呼ばれた回数は FAKE_COUNT の file に足す。FAKE_LOG があれば、名前・引数・時刻を 1 行足す（どの CLI が起動されたかの記録）。stream-json の result を 1 行出して終わる（stdin は読まない）。
// --version には答えて終わる（能力の確かめ。記録・回数に混ぜない。無いと claude の能力が出ず選べない）。
import "./guard.mjs";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("2.0.0 (fake)"); process.exit(0); }
const mode = (existsSync(process.env.FAKE_CTL ?? "") ? readFileSync(process.env.FAKE_CTL, "utf8") : "ok").trim();
let n = 0;
if (process.env.FAKE_COUNT) { try { n = readFileSync(process.env.FAKE_COUNT, "utf8").length; } catch {} appendFileSync(process.env.FAKE_COUNT, "x"); }
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${Date.now()} claude ${JSON.stringify(process.argv.slice(2)).slice(0, 160)}\n`);
process.stdin.resume();
const out = (o) => { console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: "00000000-0000-4000-8000-000000000001", total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 }, structured_output: o })); process.exit(0); };
const report = (c) => out({ lastType: "report", status: "success", content: c });
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode.startsWith("gate:")) { const g = mode.slice(5); const t = setInterval(() => { if (existsSync(g)) { clearInterval(t); report("gated done"); } }, 100); }
else if (mode === "chain" && n === 0) out({ lastType: "message", status: "ask", content: "Q1?" });
else if (mode === "chain" && n === 1) out({ lastType: "message", status: "request_approve", content: "OK to do X?" });
else report("claude done");
