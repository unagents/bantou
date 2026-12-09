#!/usr/bin/env node
// 偽の codex（test の道具）。引数と環境変数を記録し、MCP（HTTP）に接続し、裏の command を残す。
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
// `__turn <file> <turnId> <thread> <text> <userMs> <doneMs>`（queue が離して起こす）: 知らせの turn。text が session_resession の依頼なら、bantou の MCP の道具を実際に呼んでから終わる
if (argv[0] === "__turn") {
  const [, f, turn, thread, text, userMsS, doneMsS] = argv;
  const at = () => new Date().toISOString();
  const line = (type, payload) => `${JSON.stringify({ timestamp: at(), type, payload })}\n`;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const home = process.env.CODEX_HOME ?? "";
  appendFileSync(f, line("event_msg", { type: "task_started", turn_id: turn, root_turn_id: turn, started_at: Math.floor(Date.now() / 1000), model_context_window: 258400, collaboration_mode_kind: "default" }));
  await sleepMs(Number(userMsS));
  appendFileSync(f, line("event_msg", { type: "item_completed", thread_id: thread, turn_id: turn, item: { type: "UserMessage", id: `${turn}-u`, content: [{ type: "text", text, text_elements: [] }] } }));
  let answer = "ok";
  try {
    // 会話の id → その会話を起こした session の控え（実物の codex の会話は、起こした session の資格で道具を呼ぶ）
    let mcpFile = "fake-bantou-mcp.json";
    try {
      mcpFile = `fake-bantou-mcp-${readFileSync(join(home, `fake-thread-${thread}`), "utf8")}.json`;
    } catch {}
    const mcp = JSON.parse(readFileSync(join(home, mcpFile), "utf8"));
    let handoff = "fake handoff";
    try {
      handoff = readFileSync(join(home, "fake-handoff.txt"), "utf8");
    } catch {}
    const { callResession } = await import("./fake-resession-call.mjs");
    const r = await callResession(mcp.url, mcp.headers, handoff);
    answer = r.isError ? `resession error: ${r.text}` : "眠る";
    appendFileSync(join(home, "fake-resession.log"), `${JSON.stringify({ isError: r.isError, text: r.text })}\n`);
  } catch (e) {
    answer = `resession exception: ${e instanceof Error ? e.message : String(e)}`;
    appendFileSync(join(home, "fake-resession.log"), `${JSON.stringify({ exception: answer })}\n`);
  }
  await sleepMs(Math.max(50, Number(doneMsS) - Number(userMsS)));
  appendFileSync(f, line("event_msg", { type: "task_complete", turn_id: turn, last_agent_message: answer }));
  process.exit(0);
}
if (argv.includes("--version")) {
  process.stdout.write(`codex-cli ${process.env.FAKE_CODEX_VERSION ?? "0.174.0"}\n`);
  process.exit(0);
}
// `codex queue --thread <id> --message <文>`: 引数を FAKE_CODEX_QUEUE_LOG に 1 行で記録し、FAKE_CODEX_QUEUE_EXIT（既定 0）で終わる。
// 実測: 最初の turn の前は exit 1（no rollout found）、無い id は exit 1
if (argv[0] === "queue") {
  if (process.env.FAKE_CODEX_QUEUE_LOG) appendFileSync(process.env.FAKE_CODEX_QUEUE_LOG, `${JSON.stringify({ argv, codexHome: process.env.CODEX_HOME ?? null })}\n`);
  // FAKE_CODEX_QUEUE_TURN=1: 走っている偽の codex の会話の記録（CODEX_HOME/sessions の thread の file）へ、知らせの turn（開始・利用者の発言・終わり）を足す
  // queue の子 process の env は PATH・HOME・LANG と CODEX_HOME だけ（center が絞る）ので、設定は CODEX_HOME/fake-queue-turn.json からも読む
  let qcfg = {};
  try {
    qcfg = JSON.parse(readFileSync(join(process.env.CODEX_HOME ?? "", "fake-queue-turn.json"), "utf8"));
  } catch {}
  const qenv = (k) => process.env[k] ?? qcfg[k];
  if (qenv("FAKE_CODEX_QUEUE_TURN") && process.env.CODEX_HOME) {
    const thread = argv[argv.indexOf("--thread") + 1];
    const text = argv[argv.indexOf("--message") + 1];
    const walk = (d) => {
      let out = [];
      try {
        for (const e of readdirSync(d, { withFileTypes: true })) out = out.concat(e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
      } catch {}
      return out;
    };
    const f = walk(join(process.env.CODEX_HOME, "sessions")).find((x) => x.includes(thread));
    if (f) {
      const at = () => new Date().toISOString();
      const turn = `019b7ca9-ffff-7003-8000-${Date.now().toString(16).padStart(12, "0")}`; // 呼ぶたびに別の turn（同じ id では、前の turn の続きに見える）
      const line = (type, payload) => `${JSON.stringify({ timestamp: at(), type, payload })}\n`;
      // 実測（codex 0.174.0）: task_started が先に書かれ、利用者の発言はその 20 ms〜1.6 秒後。終わり（task_complete）はさらに後
      // どちらも queue の process が終わった後に離れた process が足す（queue 自体はすぐ終わる。実物と同じ）
      const started = line("event_msg", { type: "task_started", turn_id: turn, root_turn_id: turn, started_at: Math.floor(Date.now() / 1000), model_context_window: 258400, collaboration_mode_kind: "default" });
      appendFileSync(f, started);
      const userLine = line("event_msg", { type: "item_completed", thread_id: thread, turn_id: turn, item: { type: "UserMessage", id: `${turn}-u`, content: [{ type: "text", text, text_elements: [] }] } });
      const done = line("event_msg", { type: "task_complete", turn_id: turn, last_agent_message: "ok" });
      const userMs = Number(qenv("FAKE_CODEX_QUEUE_USER_MS") ?? 200);
      const doneMs = Math.max(userMs + 50, Number(qenv("FAKE_CODEX_QUEUE_TURN_MS") ?? 300));
      if (text.includes("session_resession")) {
        const t = spawn(process.execPath, [fileURLToPath(import.meta.url), "__turn", f, turn, thread, text, String(userMs), String(doneMs)], { detached: true, stdio: "ignore" });
        t.unref();
        process.exit(0);
      }
      // FAKE_CODEX_QUEUE_GATE（file の path）: その file が出来るまで turn を終えない（合図で制御。時間で待たない）
      const gate = qenv("FAKE_CODEX_QUEUE_GATE");
      // 合図を待つ間、queue を起こした親（center か test）が終わるか、合図の file の dir が消えたら（test の後片付け）、待つのをやめて終わる（合図が来ない test で、離れた process を残さない）
      const owner = process.ppid;
      const gone = `(()=>{try{process.kill(${owner},0)}catch(e){if(e.code!=="EPERM")return true}return !fs.existsSync(${JSON.stringify(dirname(gate ?? "."))})})()`;
      const finish = gate ? `const w=()=>fs.existsSync(${JSON.stringify(gate)})?fs.appendFileSync(${JSON.stringify(f)},${JSON.stringify(done)}):${gone}?process.exit(0):setTimeout(w,30);w()` : `fs.appendFileSync(${JSON.stringify(f)},${JSON.stringify(done)})`;
      const code = `const fs=require("fs");setTimeout(()=>{try{fs.appendFileSync(${JSON.stringify(f)},${JSON.stringify(userLine)})}catch{}},${userMs});setTimeout(()=>{${finish}},${doneMs})`;
      const child = spawn(process.execPath, ["-e", code], { detached: true, stdio: "ignore" });
      child.unref();
    }
  }
  const code = Number(process.env.FAKE_CODEX_QUEUE_EXIT ?? 0);
  if (code !== 0) process.stderr.write("no rollout found\n");
  process.exit(code);
}
// 合図の file（時間で待たない）: FAKE_CODEX_GATE_DIR/hold-<cwd の名前> がある間は、会話の記録の file（完全な id = file の名前）だけを出さない。端末の題名（id の先頭）と working は実物どおり先に出る。test が file を消すと出す
const gateDir = process.env.FAKE_CODEX_GATE_DIR;
const held = () => gateDir !== undefined && existsSync(join(gateDir, `hold-${process.cwd().split("/").pop()}`));
const whenReleased = (fn) => (held() ? setTimeout(() => whenReleased(fn), 30) : fn());
const rec = process.env.FAKE_CODEX_RECORD;
if (rec) writeFileSync(rec, JSON.stringify({ argv, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("BANTOU_"))), cwd: process.cwd(), pid: process.pid }));

// `-c mcp_servers.<名>={url="…",bearer_token_env_var="…",env_http_headers={"H"="E"}}` を読んで、実際に接続する
const str = '"((?:[^"\\\\]|\\\\.)*)"';
for (let i = 0; i < argv.length - 1; i++) {
  if (argv[i] !== "-c" || !argv[i + 1].startsWith("mcp_servers.")) continue;
  const v = argv[i + 1];
  const url = new RegExp(`url=${str}`).exec(v)?.[1];
  if (!url) continue;
  const headers = {};
  const isBantou = argv[i + 1].startsWith("mcp_servers.bantou=");
  const bearer = new RegExp(`bearer_token_env_var=${str}`).exec(v)?.[1];
  if (bearer) headers.authorization = `Bearer ${process.env[bearer]}`;
  const eh = /env_http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "";
  for (const m of eh.matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = process.env[m[2]] ?? "";
  const hh = /[^_]http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "";
  for (const m of hh.matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = m[2];
  // 控えの置き場（CODEX_HOME）が無い test（架空の path を渡す物）でも、接続は止めない
  if (isBantou && process.env.CODEX_HOME) {
    try {
      writeFileSync(join(process.env.CODEX_HOME, "fake-bantou-mcp.json"), JSON.stringify({ url, headers }));
      // session（cwd の末尾）ごとの控え。別の session が起きても、この session の資格を上書きしない（知らせの turn は会話の id からこちらを引く）
      writeFileSync(join(process.env.CODEX_HOME, `fake-bantou-mcp-${process.cwd().split("/").pop()}.json`), JSON.stringify({ url, headers }));
    } catch {}
  }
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
  // FAKE_CODEX_FRESH_ID=1: 新しい会話（resume でない起動）は、起動のたびに別の会話の id にする（実物と同じ）
  const id = resumeAt && !resumeAt.startsWith("-") ? resumeAt : process.env.FAKE_CODEX_FRESH_ID ? crypto.randomUUID() : sceneId;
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
  const until = process.env.FAKE_CODEX_UNTIL ? Number(process.env.FAKE_CODEX_UNTIL) : undefined;
  const home = process.env.CODEX_HOME;
  // 題名（OSC）には会話の id の先頭 29 字だけが「...」つきで出る。center はこの先頭で記録を探すので、そこも入れ替える（入れ替えないと、新しい id の会話の記録が見つからない）
  const shortOf = (x) => `${x.slice(0, 29)}...`;
  const fixId = (t) => t.split(sceneId).join(id).split(shortOf(sceneId)).join(shortOf(id));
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
  if (home) {
    try {
      writeFileSync(join(home, `fake-thread-${id}`), process.cwd().split("/").pop());
    } catch {}
  }
  const d = new Date(origin);
  const pad = (n) => String(n).padStart(2, "0");
  for (const f of scene.files) {
    const existing = findFile();
    const name = f.path.split("/").pop();
    const path = existing ?? join(home, "sessions", String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()), `rollout-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-${fixId(name).replace(/^rollout-.{19}-/, "")}`);
    for (const l of f.lines) {
      const sceneAt = Date.parse(l.timestamp);
      if (until !== undefined && sceneAt - scene.launchedAt > until) continue; // 場面の途中で止める（その画面のまま残る）
      let text = fixId(JSON.stringify({ ...l, timestamp: new Date(origin + (sceneAt - scene.launchedAt)).toISOString() }));
      if (sceneUser !== undefined && prompt !== undefined) text = text.split(JSON.stringify(sceneUser).slice(1, -1)).join(JSON.stringify(prompt).slice(1, -1));
      const write = () =>
        whenReleased(() => {
          mkdirSync(dirname(path), { recursive: true });
          appendFileSync(path, `${text}\n`);
        });
      if (sceneAt < scene.launchedAt) {
        if (!existing) write();
      } else if (!(existing && process.env.FAKE_CODEX_NO_REPLAY)) setTimeout(write, Math.max(0, sceneAt - scene.launchedAt)); // FAKE_CODEX_NO_REPLAY=1: 続きの起動（記録が在る）では、場面の turn を流し直さない（実物と同じ）
    }
  }
  for (const [at, s] of scene.tty) if (until === undefined || at - scene.launchedAt <= until) setTimeout(() => process.stdout.write(Buffer.from(fixId(s), "latin1")), Math.max(0, at - scene.launchedAt));
  if (!process.env.FAKE_CODEX_BG) {
    const closed = () => process.exit(0);
    if (process.stdin.isTTY) process.stdin.setRawMode(true); // 実物と同じく、改行を待たずに byte を受け取る
    // FAKE_CODEX_STDIN_LOG: 受け取った byte を hex で足す（端末へ何も書かれていない事の確かめ）
    process.stdin.on("data", (b) => process.env.FAKE_CODEX_STDIN_LOG && appendFileSync(process.env.FAKE_CODEX_STDIN_LOG, b.toString("hex")));
    // FAKE_CODEX_STDIN_RECORD=1: 端末の道で渡った入力（Enter まで）を、実物と同じく利用者の発言として記録に書く（turn の開始と終わりも足す）
    if (process.env.FAKE_CODEX_STDIN_RECORD) {
      let buf = "";
      process.stdin.on("data", (b) => {
        buf += b.toString("utf8");
        let k;
        while ((k = buf.indexOf("\r")) >= 0) {
          const text = buf.slice(0, k).split("\x1b[200~").join("").split("\x1b[201~").join("");
          buf = buf.slice(k + 1);
          const f = findFile();
          if (!f || text.trim() === "") continue;
          const turn = `019b7ca9-eeee-7003-8000-${Date.now().toString(16).padStart(12, "0")}`;
          const at = new Date().toISOString();
          const ln = (payload) => `${JSON.stringify({ timestamp: at, type: "event_msg", payload })}\n`;
          appendFileSync(f, ln({ type: "task_started", turn_id: turn, root_turn_id: turn, started_at: Math.floor(Date.now() / 1000), model_context_window: 258400, collaboration_mode_kind: "default" }) + ln({ type: "item_completed", thread_id: id, turn_id: turn, item: { type: "UserMessage", id: `${turn}-u`, content: [{ type: "text", text, text_elements: [] }] } }) + ln({ type: "task_complete", turn_id: turn, last_agent_message: "ok" }));
        }
      });
    }
    // FAKE_CODEX_ABORT_ON_EXIT=1: 端末が閉じた時、終わっていない最後の turn に turn_aborted を書く（実物の停止の時と同じ）
    const abortOpen = () => {
      if (!process.env.FAKE_CODEX_ABORT_ON_EXIT) return;
      const f = findFile();
      if (!f) return;
      const open = new Set();
      for (const l of readFileSync(f, "utf8").split("\n")) {
        try {
          const p = JSON.parse(l).payload;
          if (p?.type === "task_started") open.add(p.turn_id);
          if (p?.type === "task_complete" || p?.type === "turn_aborted") open.delete(p.turn_id);
        } catch {}
      }
      const at = new Date().toISOString();
      for (const t of open) appendFileSync(f, `${JSON.stringify({ timestamp: at, type: "event_msg", payload: { type: "turn_aborted", turn_id: t, reason: "interrupted" } })}\n`);
    };
    process.stdin.on("end", () => (abortOpen(), closed()));
    process.stdin.on("error", () => (abortOpen(), closed()));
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
