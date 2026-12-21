// 偽の claude（契約の対話の側の test 用）。発言ごとの動き: ask / ask-cancel（can_use_tool を出す）、chunk（1 行を 2 回に割って書く）、
// hold（result を返さない）、fail（stderr に書いて code 1）、grand（孫の process を起こし pid を書く）、他は echo。--resume に "missing" が来たら session 無しで終わる。
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const a = process.argv;
if (a.includes("missing")) { process.stderr.write("No conversation found with session ID: missing\n"); process.exit(1); }
const sid = a.includes("--resume") ? a[a.indexOf("--resume") + 1] : "sess-new";
const asst = (t) => out({ type: "assistant", session_id: sid, message: { id: "m" + Math.random(), role: "assistant", content: [{ type: "text", text: t }] } });
const done = (t) => out({ type: "result", subtype: "success", is_error: false, session_id: sid, result: t });
out({ type: "system", subtype: "init", session_id: sid, model: "m", permissionMode: "default" });
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") return out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: { argv: a.slice(2) } } });
  if (v.type === "control_response") { asst("got:" + v.response.response.behavior); return done("got"); }
  if (v.type !== "user") return;
  const c = v.message.content;
  const t = typeof c === "string" ? c : c.filter((b) => b.type === "text").map((b) => b.text).join("");
  if (t === "ask" || t.startsWith("ask:")) return out({ type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } });
  if (t === "ask-cancel") return out({ type: "control_request", request_id: "r-2", request: { subtype: "can_use_tool", tool_name: "Bash", input: {} } });
  if (t === "chunk") { const s = JSON.stringify({ type: "assistant", session_id: sid, message: { id: "mc", role: "assistant", content: [{ type: "text", text: "chunked" }] } }) + "\n"; process.stdout.write(s.slice(0, 20)); return setTimeout(() => { process.stdout.write(s.slice(20)); done("chunked"); }, 30); }
  if (t.startsWith("iserr:")) { out({ type: "result", subtype: "success", is_error: true, session_id: sid, result: t.slice(6) }); return setTimeout(() => process.exit(0), 50); }
  if (t === "errsub") { out({ type: "result", subtype: "error_during_execution", is_error: false, session_id: sid, errors: ["bad"] }); return setTimeout(() => process.exit(0), 50); }
  if (t === "hold") return; // result を返さない（turn が開いたまま）
  if (t.startsWith("failmsg:")) { process.stderr.write(t.slice(8) + "\n"); return process.exit(1); }
  if (t === "fail") { process.stderr.write("boom\n"); return process.exit(1); }
  if (t === "grand") { const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); asst("grand:" + c.pid); return done("grand"); }
  asst("echo:" + t); done("echo:" + t);
});
