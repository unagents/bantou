// 偽の claude（一時チャットの test 専用）。本物の claude は起こさない。
//   起動で system/init。initialize は success。起動ごとに FAKE_ARGV_LOG へ pid を 1 行足す。
//   発言 "tool <Name> <json>" → can_use_tool（request_id cu-N）。返事を FAKE_TEMP_OUT へ 1 行足し、result で終える。
//   発言 "hook <Name> <json>" → --settings の PreToolUse の hook の command を実際に起こし（stdin に tool_name・tool_input、env はそのまま）、{hook:{exit,stderr}} を FAKE_TEMP_OUT へ足して "hook-exit:<n>" と答える。
//   他の発言 → "temp-reply:<発言>" と result。
import { createInterface } from "node:readline";
import { appendFileSync as appendFs } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
// FAKE_REC_URL があれば、記録を file に書かず test の http へ送る（macOS の本物の壁の中では file に書けない）
const appendFileSync = (path, line) => (process.env.FAKE_REC_URL ? void execFileSync("curl", ["-s", "--data-binary", "@-", `${process.env.FAKE_REC_URL}/?f=${encodeURIComponent(path)}`], { input: line }) : appendFs(path, line));
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
if (process.env.FAKE_ARGV_LOG) appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify({ argv: process.argv.slice(2), pid: process.pid }) + "\n");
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
    const h = /^hook (\S+) (.*)$/.exec(text);
    if (h) {
      const argv = process.argv.slice(2);
      const st = JSON.parse(argv[argv.indexOf("--settings") + 1]);
      const cmd = st.hooks.PreToolUse[0].hooks[0].command;
      const c = spawn("/bin/sh", ["-c", cmd], { env: process.env, stdio: ["pipe", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.stdin.end(JSON.stringify({ tool_name: h[1], tool_input: JSON.parse(h[2]) }));
      c.on("close", (code) => {
        if (process.env.FAKE_TEMP_OUT) appendFileSync(process.env.FAKE_TEMP_OUT, JSON.stringify({ hook: { exit: code, stderr: err.slice(0, 300) } }) + "\n");
        out({ type: "assistant", session_id: sid, message: { id: `m-${++n}`, role: "assistant", content: [{ type: "text", text: `hook-exit:${code}` }] } });
        out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "ok" });
      });
      return;
    }
    const m = /^tool (\S+) (.*)$/.exec(text);
    if (m) return out({ type: "control_request", request_id: `cu-${++n}`, request: { subtype: "can_use_tool", tool_name: m[1], input: JSON.parse(m[2]), tool_use_id: `tu-${n}` } });
    out({ type: "assistant", session_id: sid, message: { id: `m-${++n}`, role: "assistant", content: [{ type: "text", text: `temp-reply:${text}` }] } });
    out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "ok" });
  }
});
rl.on("close", () => {
  // FAKE_TEMP_IMMORTAL=1: stdin が閉じても生き残る（center が SIGKILL で落ちた後の孤児の掃除を見る test 用）
  if (process.env.FAKE_TEMP_IMMORTAL === "1") setInterval(() => {}, 1000);
  else process.exit(0);
});
