// 偽の claude（supervisor の test 専用）。本物の claude は起こさない。
//   起動で system/init（session_id は --resume の値、無ければ s1。argv を載せる）。initialize は success。
//   発言 "midturn" → assistant の text だけ出して result を出さない（turn の途中）。
//   発言 "crash" → code 3 で終わる。"/clear" → 新しい session_id（s-clear）の system/init と result。他は assistant と result。
//   FAKE_PEER=1 なら initialize の後、messenger の知らせで自分で始める turn（B22 の実測の並び）を 1 回出す:
//     command_lifecycle started → system/init → system/status → user（isReplay・isSynthetic・origin peer）→ tool_use → tool_result
//     → assistant text "peer-reply" → result → command_lifecycle completed。
//   FAKE_ECHO=1 なら center の発言を command_lifecycle で挟み、user の echo（isReplay、origin 無し）を返す。
//   FAKE_CRASH_ON_RESUME=1 なら --resume で起きた時も initialize の後すぐ code 3 で終わる。
//   FAKE_FAIL_FILE の file が在れば、起動してすぐ code 3 で終わる（起動の失敗。B13 の起床の失敗）。中身が "once" なら file を消してから終わる（1 回目だけ落ちる）。
//   FAKE_SLOW_MARK を含む発言は、応答（assistant・result）を FAKE_SLOW_MS（既定 300）遅らせる（turn の最中に道具を呼ぶ間を作る。B13）。
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
if (process.env.FAKE_FAIL_FILE && existsSync(process.env.FAKE_FAIL_FILE)) {
  if (readFileSync(process.env.FAKE_FAIL_FILE, "utf8") === "once") rmSync(process.env.FAKE_FAIL_FILE, { force: true });
  process.exit(3);
}
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const argv = process.argv.slice(2);
const ri = argv.indexOf("--resume");
if (ri >= 0 && process.env.FAKE_EXIT_ON_RESUME === "1") process.exit(3); // E1d: --resume で起きた時は起動してすぐ終わる（resume の失敗）
let sid = ri >= 0 ? argv[ri + 1] : "s1";
// FAKE_ARGV_OUT があれば、受けた argv・作業 dir・見たい env をその file に書く（秘密の値は書かず、在るかだけ）
if (process.env.FAKE_ARGV_OUT) writeFileSync(process.env.FAKE_ARGV_OUT, JSON.stringify({ argv, cwd: process.cwd(), env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, CLAUDECODE: process.env.CLAUDECODE ?? null, hasToken: !!process.env.BANTOU_SESSION_TOKEN, hasLauncherKey: process.env.BANTOU_CENTER_LAUNCHER_KEY !== undefined } }));
// FAKE_ARGV_LOG があれば、起動ごとに argv・作業 dir・pid を 1 行足す（通しの test 用）
// macOS の一時チャットは本物の壁（sandbox-exec）の中で動き、file に書けない。その時は FAKE_REC_URL の test の http へ送る（書くのは test の側）
if (process.env.FAKE_ARGV_LOG) {
  const line = JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\n";
  try { appendFileSync(process.env.FAKE_ARGV_LOG, line); } catch (e) {
    if (!process.env.FAKE_REC_URL) throw e;
    execFileSync("curl", ["-s", "--data-binary", "@-", `${process.env.FAKE_REC_URL}/?f=${encodeURIComponent(process.env.FAKE_ARGV_LOG)}`], { input: line });
  }
}
// FAKE_REJECT_MODEL=<id>: --model がその値なら、FAKE_REJECT_MODE が exit の時は起動してすぐ stderr に理由を書いて終わる。他（既定）は、最初の発言の turn を「モデルが無い」の error の result で返す
const rejectModel = process.env.FAKE_REJECT_MODEL && argv.indexOf("--model") >= 0 && argv[argv.indexOf("--model") + 1] === process.env.FAKE_REJECT_MODEL ? process.env.FAKE_REJECT_MODEL : null;
const rejectText = rejectModel ? `There's an issue with the selected model (${rejectModel}). It may not exist or you may not have access to it.${process.env.FAKE_REJECT_EXTRA ?? ""}` : "";
if (rejectModel && process.env.FAKE_REJECT_MODE === "exit") { process.stderr.write(rejectText + "\n"); process.exit(1); }
out({ type: "system", subtype: "init", session_id: sid, argv });
const echo = process.env.FAKE_ECHO === "1";
let cmd = 0;
const peerTurn = () => {
  const id = `peer-${++cmd}`;
  out({ type: "command_lifecycle", state: "started", command_id: id });
  out({ type: "system", subtype: "init", session_id: sid });
  out({ type: "system", subtype: "status", status: "requesting", session_id: sid });
  out({
    type: "user",
    session_id: sid,
    isReplay: true,
    isSynthetic: true,
    origin: { kind: "peer", from: "unknown", verifiedPeerPid: 4242 },
    message: { role: "user", content: "Another Claude session sent a message:\n[agent-messenger] 未読 1 件。check_messages で受信してください" },
  });
  out({ type: "assistant", session_id: sid, message: { id: `m-${id}-1`, role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "check_messages", input: {} }] } });
  out({ type: "user", session_id: sid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "msg" }] } });
  out({ type: "assistant", session_id: sid, message: { id: `m-${id}-2`, role: "assistant", content: [{ type: "text", text: "peer-reply" }] } });
  out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "peer-reply" });
  out({ type: "command_lifecycle", state: "completed", command_id: id });
};
const rl = createInterface({ input: process.stdin });
let ctxCalls = 0;
// FAKE_RESESSION=1: 発言に session_resession が在れば、--mcp-config の bantou の MCP の道具を実際に呼ぶ（引継ぎは CLAUDE_CONFIG_DIR/fake-handoff.txt。E2-3g4b）
const resession = async () => {
  try {
    const e = JSON.parse(argv[argv.indexOf("--mcp-config") + 1])?.mcpServers?.bantou;
    const { callResession, expandHeaders } = await import("../helpers/fake-resession-call.mjs");
    let handoff = "fake handoff";
    try { handoff = readFileSync(join(process.env.CLAUDE_CONFIG_DIR ?? "", "fake-handoff.txt"), "utf8"); } catch {}
    const r = await callResession(e.url, expandHeaders(e.headers), handoff);
    return r.isError ? `resession error: ${r.text}` : "眠る";
  } catch (err) {
    return `resession exception: ${err instanceof Error ? err.message : String(err)}`;
  }
};
rl.on("line", async (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    // FAKE_CONTROL_OUT があれば、受けた control の subtype と中身を 1 行ずつ足す
    if (process.env.FAKE_CONTROL_OUT) appendFileSync(process.env.FAKE_CONTROL_OUT, JSON.stringify(v.request) + "\n");
    // get_context_usage（B10）: FAKE_CTX=unsupported で unsupported_request、FAKE_CTX_DELAY_MS で答えを遅らせる。答えの totalTokens は呼びごとに 1000 ずつ増える
    if (v.request.subtype === "get_context_usage") {
      if (process.env.FAKE_CTX === "unsupported") return out({ type: "control_response", response: { subtype: "error", request_id: v.request_id, error: "Unsupported control request subtype: get_context_usage", error_code: "unsupported_request" } });
      ctxCalls++;
      const body = { totalTokens: ctxCalls * 1000, maxTokens: 200000, percentage: ctxCalls * 0.5, model: "claude-x", categories: [] };
      const reply = () => out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: body } });
      const d = Number(process.env.FAKE_CTX_DELAY_MS ?? 0);
      return d > 0 ? void setTimeout(reply, d) : reply();
    }
    out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: v.request.subtype === "initialize" ? { capabilities: ["msg_lifecycle_v1"], commands: [] } : {} } });
    if (v.request.subtype === "initialize" && process.env.FAKE_PEER === "1") setTimeout(peerTurn, 30);
    if (v.request.subtype === "initialize" && ri >= 0 && process.env.FAKE_CRASH_ON_RESUME === "1") setTimeout(() => process.exit(3), 20);
    return;
  }
  // "ask" の発言には can_use_tool を出し、その返事を FAKE_ASK_OUT に書いて result で終える
  if (v.type === "control_response") {
    if (v.response?.request_id === "cu1") {
      if (process.env.FAKE_ASK_OUT) writeFileSync(process.env.FAKE_ASK_OUT, JSON.stringify(v.response));
      out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "asked" });
    }
    return;
  }
  if (v.type === "user") {
    // B14: FAKE_USER_OUT があれば、受けた user の行をその file に足す
    if (process.env.FAKE_USER_OUT) appendFileSync(process.env.FAKE_USER_OUT, JSON.stringify(v) + "\n");
    const text = v.message?.content;
    if (process.env.FAKE_RESESSION === "1" && typeof text === "string" && text.includes("session_resession")) {
      const answer = await resession();
      out({ type: "assistant", session_id: sid, message: { id: `m-${Date.now()}`, role: "assistant", content: [{ type: "text", text: answer }] } });
      return out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: answer });
    }
    // "midturn": 文章を出したまま result を出さない（turn の途中。center の SIGTERM の test 用）
    if (text === "midturn") return out({ type: "assistant", session_id: sid, message: { id: `m-mid-${Date.now()}`, role: "assistant", content: [{ type: "text", text: "partway" }] } });
    if (rejectModel) return out({ type: "result", subtype: "success", session_id: sid, is_error: true, result: rejectText });
    if (text === "crash") return setTimeout(() => process.exit(3), 10);
    if (text === "ask") return out({ type: "control_request", request_id: "cu1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "tu-ask" } });
    if (text === "/clear") {
      sid = "s-clear";
      out({ type: "system", subtype: "init", session_id: sid });
      return out({ type: "result", subtype: "success", session_id: sid, is_error: false });
    }
    if (text === "usage-limit") return out({ type: "result", subtype: "error_during_execution", session_id: sid, is_error: true, terminal_reason: "usage_limit_exceeded" });
    // "intake-tool": 文の差分（stream_event）→ 道具の始まりと終わり → 確定した文（入口の試験用。#198）
    if (text === "intake-tool") {
      out({ type: "stream_event", session_id: sid, event: { type: "message_start", message: { id: "m-intake-1" } } });
      out({ type: "stream_event", session_id: sid, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "par" } } });
      out({ type: "assistant", session_id: sid, message: { id: "m-intake-1", role: "assistant", content: [{ type: "tool_use", id: "tu-intake", name: "Bash", input: { command: "ls" } }] } });
      out({ type: "user", session_id: sid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-intake", content: "ok" }] } });
      out({ type: "assistant", session_id: sid, message: { id: "m-intake-2", role: "assistant", content: [{ type: "text", text: "tool done" }] } });
      return out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "tool done" });
    }
    const id = `c-${++cmd}`;
    if (process.env.FAKE_SLOW_MARK && typeof text === "string" && text.includes(process.env.FAKE_SLOW_MARK)) {
      return void setTimeout(() => {
        out({ type: "assistant", session_id: sid, message: { id: `m-${id}`, role: "assistant", content: [{ type: "text", text: "眠る" }] } });
        out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "眠る" });
      }, Number(process.env.FAKE_SLOW_MS ?? 300));
    }
    if (echo) {
      out({ type: "command_lifecycle", state: "started", command_id: id });
      out({ type: "user", session_id: sid, isReplay: true, message: { role: "user", content: text } });
    }
    out({ type: "assistant", session_id: sid, message: { id: `m-${Date.now()}`, role: "assistant", content: [{ type: "text", text: "reply" }] } });
    out({ type: "result", subtype: "success", session_id: sid, is_error: false, result: "reply" });
    if (echo) out({ type: "command_lifecycle", state: "completed", command_id: id });
  }
});
// FAKE_STAY_ON_CLOSE=1: stdin が閉じても終わらない（center が SIGKILL された後に残る孤児の再現。E2-3g4b）
rl.on("close", () => { if (process.env.FAKE_STAY_ON_CLOSE === "1") return void setInterval(() => {}, 1000); process.exit(0); });
