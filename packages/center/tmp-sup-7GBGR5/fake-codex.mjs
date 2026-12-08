#!/usr/bin/env node
// 偽の codex（test の道具）。引数と環境変数を記録し、MCP（HTTP）に接続し、裏の command を残す。
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
if (rec) writeFileSync(rec, JSON.stringify({ argv, env: process.env, cwd: process.cwd(), pid: process.pid }));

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

// 場面の再生: FAKE_CODEX_SCENE=<場面の名前>（test/fixtures/codex/scenes）。実物から取った OSC・題名・会話の記録を、取った時の間隔で出す。
// 起動の引数の指示（`--` の後）は、記録に利用者の発言として書く。`resume <id>` の id は場面の会話の id と入れ替える（同じ記録の file に続けて書く）。
// 時刻は今に直す。実物と同じく、stdin の終わり（端末が閉じた）で終わる。
if (process.env.FAKE_CODEX_SCENE) {
  const dir = process.env.FAKE_CODEX_SCENES_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "../fixtures/codex/scenes");
  const scene = JSON.parse(readFileSync(join(dir, `${process.env.FAKE_CODEX_SCENE}.json`), "utf8"));
  const sceneId = scene.files[0].lines[0].payload.id;
  const resumeAt = argv[0] === "resume" ? argv[1] : undefined;
  const id = resumeAt && !resumeAt.startsWith("-") ? resumeAt : sceneId;
  const dd = argv.indexOf("--");
  const prompt = dd >= 0 ? argv[dd + 1] : undefined;
  const sceneUser = (() => {
    for (const l of scene.files[0].lines) {
      const c = l.payload?.role === "user" ? l.payload.content?.[0]?.text : undefined;
      if (typeof c === "string" && !c.startsWith("<")) return c;
    }
    return undefined;
  })();
  const origin = Date.now();
  const home = process.env.CODEX_HOME;
  const fixId = (t) => t.split(sceneId).join(id);
  const findFile = () => {
    const walk = (d) => {
      let out = [];
      try {
        for (const e of readdirSync(d, { withFileTypes: true })) out = out.concat(e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
      } catch {}
      return out;
    };
    return walk(join(home, "sessions")).find((f) => f.includes(id));
  };
  const d = new Date(origin);
  const pad = (n) => String(n).padStart(2, "0");
  for (const f of scene.files) {
    const existing = findFile();
    const name = f.path.split("/").pop();
    const path = existing ?? join(home, "sessions", String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()), `rollout-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-${fixId(name).replace(/^rollout-.{19}-/, "")}`);
    for (const l of f.lines) {
      const sceneAt = Date.parse(l.timestamp);
      let text = fixId(JSON.stringify({ ...l, timestamp: new Date(origin + (sceneAt - scene.launchedAt)).toISOString() }));
      if (sceneUser !== undefined && prompt !== undefined) text = text.split(JSON.stringify(sceneUser).slice(1, -1)).join(JSON.stringify(prompt).slice(1, -1));
      const write = () => {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${text}\n`);
      };
      if (sceneAt < scene.launchedAt) {
        if (!existing) write();
      } else setTimeout(write, Math.max(0, sceneAt - scene.launchedAt));
    }
  }
  for (const [at, s] of scene.tty) setTimeout(() => process.stdout.write(Buffer.from(fixId(s), "latin1")), Math.max(0, at - scene.launchedAt));
  if (!process.env.FAKE_CODEX_BG) {
    const closed = () => process.exit(0);
    process.stdin.on("data", () => {});
    process.stdin.on("end", closed);
    process.stdin.on("error", closed);
    process.on("SIGHUP", () => {});
    setInterval(() => {}, 1000);
  }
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
