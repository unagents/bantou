// 偽の claude（中断の試験用）。発言には assistant を 1 つ返すだけで result を返さない（turn が開いたまま）。
// control_request の interrupt を受けたら success を答え、中断の result（terminal_reason: aborted_streaming）を返す。他の control_request は success。
import { createInterface } from "node:readline";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const sid = "sess-int";
out({ type: "system", subtype: "init", session_id: sid, model: "m", permissionMode: "default" });
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: {} } });
    if (v.request?.subtype === "interrupt") out({ type: "result", subtype: "error_during_execution", is_error: true, session_id: sid, terminal_reason: "aborted_streaming" });
    return;
  }
  if (v.type !== "user") return;
  out({ type: "assistant", session_id: sid, message: { id: "m-int", role: "assistant", content: [{ type: "text", text: "working" }] } });
});
rl.on("close", () => process.exit(0));
