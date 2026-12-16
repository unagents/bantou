// 偽の claude（一時チャットの test 専用）。本物の claude は起こさない。
//   起動で system/init。initialize は success。起動ごとに FAKE_ARGV_LOG へ pid を 1 行足す。
//   発言 "tool <Name> <json>" → can_use_tool（request_id cu-N）。返事を FAKE_TEMP_OUT へ 1 行足し、result で終える。
//   他の発言 → "temp-reply:<発言>" と result。
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
if (process.env.FAKE_ARGV_LOG) appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify({ pid: process.pid }) + "\n");
const sid = "temp-sid";
out({ type: "system", subtype: "init", session_id: sid });
let n = 0;
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    return out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: v.request.subtype === "initialize" ? { capabilities: [], commands: [] } : {} } });
  }
  if (v.type === "control_response") {
    if (String(v.response?.request_id).startsWith("cu-")) {
      if (process.env.FAKE_TEMP_OUT) appendFileSync(process.env.FAKE_TEMP_OUT, JSON.stringify(v.response) + "\n");
      out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "done" });
    }
    return;
  }
  if (v.type === "user") {
    const text = String(v.message?.content);
    const m = /^tool (\S+) (.*)$/.exec(text);
    if (m) return out({ type: "control_request", request_id: `cu-${++n}`, request: { subtype: "can_use_tool", tool_name: m[1], input: JSON.parse(m[2]), tool_use_id: `tu-${n}` } });
    out({ type: "assistant", session_id: sid, message: { id: `m-${++n}`, role: "assistant", content: [{ type: "text", text: `temp-reply:${text}` }] } });
    out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "ok" });
  }
});
rl.on("close", () => process.exit(0));
