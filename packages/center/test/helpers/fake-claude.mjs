#!/usr/bin/env node
// 偽の claude（center の smoke test 用）。実際の pty wrapper の中で動く。
// 接続の文言を出し、起動の 0.4 秒後に 1 turn を実行する: 会話の記録（CLAUDE_CONFIG_DIR/projects/<cwd>/）へ assistant の使用量を書き、
// --settings の statusLine の command を実際に実行して JSON を渡す。FAKE_CLAUDE_RECORD に起動の引数を 1 行ずつ足す。端末が閉じたら終わる。
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const argv = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_RECORD) appendFileSync(process.env.FAKE_CLAUDE_RECORD, `${JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid })}\n`);
const si = argv.indexOf("--settings");
let statusCmd = null;
try {
  statusCmd = si >= 0 ? JSON.parse(argv[si + 1])?.statusLine?.command ?? null : null;
} catch {}
const tokens = Number(process.env.FAKE_CLAUDE_TOKENS ?? 6000);
if (!(process.env.FAKE_CLAUDE_LIVE && basename(process.cwd()) === "smoke-owner" && process.env.FAKE_CLAUDE_OWNER_SCREEN !== "0")) setTimeout(() => process.stdout.write(`\n/remote-control is active\nhttps://claude.ai/code/session_fake${process.pid}\n`), 100);
if (!(process.env.FAKE_CLAUDE_LIVE && basename(process.cwd()) === "smoke-owner")) setTimeout(() => {
  const dir = join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: "claude-fake", usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } } });
  writeFileSync(join(dir, "fake-conversation.jsonl"), `${line}\n`);
  if (statusCmd) {
    const c = spawn("/bin/sh", ["-c", statusCmd], { stdio: ["pipe", "ignore", "ignore"] });
    c.stdin.end(JSON.stringify({ model: { id: "claude-fake" }, context_window: { context_window_size: 200000, total_input_tokens: tokens, used_percentage: Math.round(tokens / 2000) / 1 } }));
  }
}, 400);
// FAKE_CLAUDE_LIVE=1: 実物に近い動き（hooks の実行・起動の指示の記録・入力の turn・session_resession の呼び出し・持ち主の確認の画面）
const live = !!process.env.FAKE_CLAUDE_LIVE;
const cfgDir = process.env.CLAUDE_CONFIG_DIR ?? "";
const transcriptDir = join(cfgDir, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
const convFile = join(transcriptDir, `live-${process.pid}.jsonl`);
const sessionId = `live-${process.pid}`;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const hooks = (() => {
  try {
    return JSON.parse(argv[si + 1])?.hooks ?? {};
  } catch {
    return {};
  }
})();
const fireHook = (event, extra = {}) =>
  new Promise((resolve) => {
    const cmd = hooks[event]?.[0]?.hooks?.[0]?.command;
    if (!cmd) return resolve();
    const c = spawn("/bin/sh", ["-c", cmd], { stdio: ["pipe", "ignore", "ignore"], env: process.env });
    c.on("close", () => resolve());
    c.on("error", () => resolve());
    c.stdin.on("error", () => {});
    c.stdin.end(JSON.stringify({ hook_event_name: event, session_id: sessionId, cwd: process.cwd(), bantou_ts: Date.now(), ...extra }));
  });
const writeTranscript = (obj) => {
  mkdirSync(transcriptDir, { recursive: true });
  appendFileSync(convFile, `${JSON.stringify({ timestamp: new Date().toISOString(), ...obj })}\n`);
};
const bantouMcp = (() => {
  try {
    const e = JSON.parse(argv[argv.indexOf("--mcp-config") + 1])?.mcpServers?.bantou;
    return e ? { url: e.url, headers: e.headers } : null;
  } catch {
    return null;
  }
})();
/** 1 turn（利用者の発言 → 必要なら session_resession → 終わり）。 */
let busy = false;
async function runTurn(text) {
  busy = true;
  await fireHook("UserPromptSubmit", { prompt: text });
  writeTranscript({ type: "user", message: { role: "user", content: text } });
  let answer = "ok";
  if (text.includes("session_resession") && bantouMcp) {
    try {
      const { callResession, expandHeaders } = await import("./fake-resession-call.mjs");
      const handoff = (() => {
        try {
          return readFileSync(join(cfgDir, "fake-handoff.txt"), "utf8");
        } catch {
          return "fake handoff";
        }
      })();
      const r = await callResession(bantouMcp.url, expandHeaders(bantouMcp.headers), handoff);
      answer = r.isError ? `resession error: ${r.text}` : "眠る";
      if (process.env.FAKE_CLAUDE_RECORD) appendFileSync(`${process.env.FAKE_CLAUDE_RECORD}.resession`, `${JSON.stringify({ isError: r.isError, text: r.text })}\n`);
    } catch (e) {
      answer = `resession exception: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  await sleepMs(100);
  writeTranscript({ type: "assistant", message: { model: "claude-fake", content: [{ type: "text", text: answer }], usage: { input_tokens: tokens, output_tokens: 10 } } });
  await fireHook("Stop", { last_assistant_message: answer });
  busy = false;
}
const ownerScreen = live && basename(process.cwd()) === "smoke-owner" && process.env.FAKE_CLAUDE_OWNER_SCREEN !== "0";
let stdinBuf = "";
const stdinLog = process.env.FAKE_CLAUDE_STDIN_LOG;
async function onLive() {
  const dd = argv.indexOf("--");
  const prompt = dd >= 0 ? argv[dd + 1] : undefined;
  await fireHook("SessionStart", { source: argv.includes("--continue") ? "resume" : "startup" });
  if (prompt) await runTurn(prompt);
}
if (live && ownerScreen) {
  // 実物の画面（setup-screens.test.ts の ACCOUNT）。選択（Enter）が来るまで他は何も出さない
  setTimeout(() => process.stdout.write("  This session belongs to another account\n\n  Started as    another account\n  Logged in as  user@example.com\n\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n"), 100);
} else if (live) setTimeout(() => void onLive(), 600);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("data", (b) => {
  if (!live) return;
  if (stdinLog) appendFileSync(`${stdinLog}.${basename(process.cwd())}`, b.toString("hex"));
  const t = b.toString("utf8");
  if (ownerScreen && !globalThis.__ownerDone) {
    if (t.includes("\r")) {
      globalThis.__ownerDone = true;
      process.stdout.write(`\n/remote-control is active\nhttps://claude.ai/code/session_fake${process.pid}\n`);
      writeTranscript({ type: "assistant", message: { model: "claude-fake", content: [{ type: "text", text: "started" }], usage: { input_tokens: tokens, output_tokens: 10 } } });
      void onLive();
    }
    return;
  }
  stdinBuf += t;
  for (;;) {
    const m = /\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(stdinBuf);
    if (!m) break;
    stdinBuf = stdinBuf.slice(m.index + m[0].length);
    void (async () => {
      while (busy) await sleepMs(50); // turn の間に届いた入力は、終わってから処理する
      await runTurn(m[1]);
    })();
  }
});
process.stdin.on("end", () => process.exit(0));
process.stdin.on("error", () => process.exit(0));
process.on("SIGHUP", () => {});
setInterval(() => {}, 1000);
