#!/usr/bin/env node
// 偽の claude（center の smoke test 用）。実際の pty wrapper の中で動く。
// 接続の文言を出し、起動の 0.4 秒後に 1 turn を実行する: 会話の記録（CLAUDE_CONFIG_DIR/projects/<cwd>/）へ assistant の使用量を書き、
// --settings の statusLine の command を実際に実行して JSON を渡す。FAKE_CLAUDE_RECORD に起動の引数を 1 行ずつ足す。端末が閉じたら終わる。
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_RECORD) appendFileSync(process.env.FAKE_CLAUDE_RECORD, `${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
const si = argv.indexOf("--settings");
let statusCmd = null;
try {
  statusCmd = si >= 0 ? JSON.parse(argv[si + 1])?.statusLine?.command ?? null : null;
} catch {}
const tokens = Number(process.env.FAKE_CLAUDE_TOKENS ?? 6000);
setTimeout(() => process.stdout.write(`\n/remote-control is active\nhttps://claude.ai/code/session_fake${process.pid}\n`), 100);
setTimeout(() => {
  const dir = join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: "claude-fake", usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 } } });
  writeFileSync(join(dir, "fake-conversation.jsonl"), `${line}\n`);
  if (statusCmd) {
    const c = spawn("/bin/sh", ["-c", statusCmd], { stdio: ["pipe", "ignore", "ignore"] });
    c.stdin.end(JSON.stringify({ model: { id: "claude-fake" }, context_window: { context_window_size: 200000, total_input_tokens: tokens, used_percentage: Math.round(tokens / 2000) / 1 } }));
  }
}, 400);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
process.stdin.on("error", () => process.exit(0));
process.on("SIGHUP", () => {});
setInterval(() => {}, 1000);
