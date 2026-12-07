#!/usr/bin/env node
// 偽の codex（test の道具）。引数と環境変数を記録し、MCP（HTTP）に接続し、裏の command を残す。
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  process.stdout.write(`codex-cli ${process.env.FAKE_CODEX_VERSION ?? "0.174.0"}\n`);
  process.exit(0);
}
// `codex queue --thread <id> --message <文>`: 引数を FAKE_CODEX_QUEUE_LOG に 1 行で記録し、FAKE_CODEX_QUEUE_EXIT（既定 0）で終わる。
// 実測: 最初の turn の前は exit 1（no rollout found）、無い id は exit 1
if (argv[0] === "queue") {
  if (process.env.FAKE_CODEX_QUEUE_LOG) appendFileSync(process.env.FAKE_CODEX_QUEUE_LOG, `${JSON.stringify({ argv, codexHome: process.env.CODEX_HOME ?? null })}\n`);
  const code = Number(process.env.FAKE_CODEX_QUEUE_EXIT ?? 0);
  if (code !== 0) process.stderr.write("no rollout found\n");
  process.exit(code);
}
const rec = process.env.FAKE_CODEX_RECORD;
if (rec) writeFileSync(rec, JSON.stringify({ argv, env: process.env, cwd: process.cwd() }));

// `-c mcp_servers.<名>={url="…",bearer_token_env_var="…",env_http_headers={"H"="E"}}` を読んで、実際に接続する
const str = '"((?:[^"\\\\]|\\\\.)*)"';
for (let i = 0; i < argv.length - 1; i++) {
  if (argv[i] !== "-c" || !argv[i + 1].startsWith("mcp_servers.")) continue;
  const v = argv[i + 1];
  const url = new RegExp(`url=${str}`).exec(v)?.[1];
  if (!url) continue;
  const headers = {};
  const bearer = new RegExp(`bearer_token_env_var=${str}`).exec(v)?.[1];
  if (bearer) headers.authorization = `Bearer ${process.env[bearer]}`;
  const eh = /env_http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "";
  for (const m of eh.matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = process.env[m[2]] ?? "";
  const hh = /[^_]http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "";
  for (const m of hh.matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = m[2];
  await fetch(url, { method: "POST", headers, body: "{}" }).catch(() => {});
}

// 裏の command（新しい session で動く。親へ signal を送っても止まらない）
// 実測の codex と同じ: SIGTERM・SIGHUP・SIGINT は裏の command を残したまま終わる（または無視する）。
// 端末が閉じた時（stdin の EOF・EIO）だけ、裏の command を片付けて終わる。
if (process.env.FAKE_CODEX_BG) {
  const bg = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
  bg.unref();
  writeFileSync(process.env.FAKE_CODEX_BG, String(bg.pid));
  const log = (w) => process.env.FAKE_CODEX_LOG && appendFileSync(process.env.FAKE_CODEX_LOG, `${w}\n`);
  process.on("SIGTERM", () => (log("SIGTERM"), process.exit(143))); // 孤児が残る
  process.on("SIGINT", () => (log("SIGINT"), process.exit(130))); // 孤児が残る
  process.on("SIGHUP", () => log("SIGHUP")); // 端末が閉じた時にも届く。ここでは片付けない（閉じたかどうかは入力の終わりで見る）
  const closed = (why) => {
    log(why);
    try { process.kill(bg.pid, "SIGKILL"); } catch {}
    process.exit(0);
  };
  process.stdin.on("data", (d) => log(`input:${JSON.stringify(String(d))}`)); // 許可待ちの時に何かを書かれていないかを見る
  process.stdin.on("end", () => closed("EOF"));
  process.stdin.on("error", () => closed("EIO"));
  process.stdout.write("ready\n");
  setInterval(() => {}, 1000);
} else {
  appendFileSync(rec ?? "/dev/null", "");
}
