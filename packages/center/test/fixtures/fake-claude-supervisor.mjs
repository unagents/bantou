// 偽の claude（supervisor の test 専用）。本物の claude は起こさない。
//   起動で system/init（session_id は --resume の値、無ければ s1。argv を載せる）。initialize は success。
//   発言 "crash" → code 3 で終わる。"/clear" → 新しい session_id（s-clear）の system/init と result。他は assistant と result。
//   FAKE_CRASH_ON_RESUME=1 なら --resume で起きた時も initialize の後すぐ code 3 で終わる。
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const argv = process.argv.slice(2);
const ri = argv.indexOf("--resume");
let sid = ri >= 0 ? argv[ri + 1] : "s1";
// FAKE_ARGV_OUT があれば、受けた argv・作業 dir・見たい env をその file に書く（秘密の値は書かず、在るかだけ）
if (process.env.FAKE_ARGV_OUT) writeFileSync(process.env.FAKE_ARGV_OUT, JSON.stringify({ argv, cwd: process.cwd(), env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, CLAUDECODE: process.env.CLAUDECODE ?? null, hasToken: !!process.env.BANTOU_SESSION_TOKEN } }));
out({ type: "system", subtype: "init", session_id: sid, argv });
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: v.request.subtype === "initialize" ? { capabilities: ["msg_lifecycle_v1"], commands: [] } : {} } });
    if (v.request.subtype === "initialize" && ri >= 0 && process.env.FAKE_CRASH_ON_RESUME === "1") setTimeout(() => process.exit(3), 20);
    return;
  }
  if (v.type === "control_response") return;
  if (v.type === "user") {
    const text = v.message?.content;
    if (text === "crash") return setTimeout(() => process.exit(3), 10);
    if (text === "/clear") {
      sid = "s-clear";
      out({ type: "system", subtype: "init", session_id: sid });
      return out({ type: "result", subtype: "success", session_id: sid, is_error: false });
    }
    out({ type: "assistant", session_id: sid, message: { id: `m-${Date.now()}`, role: "assistant", content: [{ type: "text", text: "reply" }] } });
    out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "reply" });
  }
});
rl.on("close", () => process.exit(0));
