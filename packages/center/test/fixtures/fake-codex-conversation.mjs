// 偽の `codex app-server`（X3 の supervisor の test 用）。turn の振る舞いは発言の文で変える:
//   "hold" = turn を開けたまま（steer・interrupt を待つ）、"ask" = 許可の request を出し、答えの decision を文で返す、"die" = 落ちる、
//   "turn-fail" = turn/start を error で断る（turn は始まらない）。
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
if (process.argv[2] !== "app-server") process.exit(2);
let thread = null;
let turn = null;
let seq = 0;
const asks = new Map();
const msg = (text) => {
  const id = `m${++seq}`;
  out({ method: "item/completed", params: { threadId: thread, turnId: turn, item: { type: "agentMessage", id, text, phase: null, moderation: null, memoryCitation: null, delivery: null, questions: null } } });
};
const done = (status) => {
  out({ method: "turn/completed", params: { threadId: thread, turn: { id: turn, status, error: null, items: [] } } });
  turn = null;
};
// FAKE_RESESSION=1: 発言に session_resession が在れば、`-c mcp_servers.bantou=…` の MCP の道具を実際に呼ぶ（引継ぎは CODEX_HOME/fake-handoff.txt。E2-3g4b）
const resession = async () => {
  try {
    const argv = process.argv;
    const str = '"((?:[^"\\\\]|\\\\.)*)"';
    const v = argv.find((a, i) => argv[i - 1] === "-c" && a.startsWith("mcp_servers.bantou="));
    const url = new RegExp(`url=${str}`).exec(v)[1];
    const headers = {};
    const bearer = new RegExp(`bearer_token_env_var=${str}`).exec(v)?.[1];
    if (bearer) headers.authorization = `Bearer ${process.env[bearer]}`;
    for (const m of (/env_http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "").matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = process.env[m[2]] ?? "";
    for (const m of (/[^_]http_headers=\{([^}]*)\}/.exec(v)?.[1] ?? "").matchAll(new RegExp(`${str}=${str}`, "g"))) headers[m[1]] = m[2];
    const { callResession } = await import("../helpers/fake-resession-call.mjs");
    let handoff = "fake handoff";
    try { handoff = readFileSync(join(process.env.CODEX_HOME ?? "", "fake-handoff.txt"), "utf8"); } catch {}
    const r = await callResession(url, headers, handoff);
    return r.isError ? `resession error: ${r.text}` : "眠る";
  } catch (err) {
    return `resession exception: ${err instanceof Error ? err.message : String(err)}`;
  }
};
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return out({ id: m.id, result: { userAgent: "fake/0.177.4" } });
  if (m.method === "initialized") return;
  // FAKE_CODEX_REC があれば、thread/start・thread/resume を 1 行ずつ足す（通しの test が「前の会話の続きで起きた」を確かめる）
  if (process.env.FAKE_CODEX_REC && (m.method === "thread/start" || m.method === "thread/resume")) appendFileSync(process.env.FAKE_CODEX_REC, JSON.stringify({ method: m.method, threadId: m.params?.threadId ?? null, pid: process.pid, argv: process.argv.slice(2), policy: { approvalPolicy: m.params?.approvalPolicy, sandbox: m.params?.sandbox, writableRoots: m.params?.config?.sandbox_workspace_write?.writable_roots } }) + "\n");
  if (m.method === "thread/start") {
    // FAKE_CODEX_START_HOLD=<file>: その file が在る間、thread/start の応答を返さない（会話の id が出る前の場面。無ければ待たない）
    if (process.env.FAKE_CODEX_START_HOLD) while (existsSync(process.env.FAKE_CODEX_START_HOLD)) await new Promise((r) => setTimeout(r, 50));
    thread = "th-1";
    out({ id: m.id, result: { thread: { id: thread }, model: m.params.model ?? "gpt-x" } });
    return out({ method: "thread/started", params: { thread: { id: thread } } });
  }
  if (m.method === "thread/resume") {
    thread = m.params.threadId;
    out({ id: m.id, result: { thread: { id: thread }, model: "gpt-x" } });
    return msg(`resumed ${thread}`);
  }
  if (m.method === "turn/start") {
    if (m.params.input[0].text === "turn-fail") return out({ id: m.id, error: { code: -32000, message: "turn refused" } });
    turn = `tu-${++seq}`;
    const text = m.params.input[0].text;
    // FAKE_CODEX_TURNS があれば、受けた発言の本文を 1 行ずつ足す（起こし・リセッションの最初の入力に引継ぎが入ったかを通しの test が見る）
    if (process.env.FAKE_CODEX_TURNS) appendFileSync(process.env.FAKE_CODEX_TURNS, JSON.stringify({ text, pid: process.pid }) + "\n");
    // FAKE_CODEX_TURN_HOLD=<file>: その file が在る間、turn/start の答えと turn/started を返さない（発言の直後・turn の id が決まる前の場面）
    if (process.env.FAKE_CODEX_TURN_HOLD) while (existsSync(process.env.FAKE_CODEX_TURN_HOLD)) await new Promise((r) => setTimeout(r, 20));
    out({ id: m.id, result: { turn: { id: turn, status: "inProgress" } } });
    out({ method: "turn/started", params: { threadId: thread, turn: { id: turn, status: "inProgress" } } });
    if (text === "die") process.exit(9);
    if (text === "hold") return msg(`model=${m.params.model ?? ""} approval=${m.params.approvalPolicy ?? ""} sandbox=${m.params.sandboxPolicy?.type ?? ""}`);
    if (text.startsWith("ask")) {
      const id = `srv-${++seq}`;
      asks.set(id, text);
      const method = text === "ask-input" ? "item/tool/requestUserInput" : "item/commandExecution/requestApproval";
      const params = text === "ask-input"
        ? { threadId: thread, turnId: turn, itemId: "i1", questions: [{ id: "q1", header: "H", question: "どれ?", isOther: false, isSecret: false, options: null }], isBlocking: true, autoResolutionMs: null }
        : { threadId: thread, turnId: turn, itemId: "c1", command: "rm -rf x", cwd: "/w", reason: "消す" };
      return out({ id, method, params });
    }
    if (process.env.FAKE_RESESSION === "1" && text.includes("session_resession")) {
      const t = turn;
      const answer = await resession();
      turn = t;
      msg(answer);
      return done("completed");
    }
    // "intake-tool": 文の差分 → 道具（commandExecution）の始まりと終わり → 確定した文（入口の試験用。#198）
    if (text === "intake-tool") {
      out({ method: "item/agentMessage/delta", params: { threadId: thread, turnId: turn, itemId: "im-intake", delta: "par" } });
      out({ method: "item/started", params: { threadId: thread, turnId: turn, item: { type: "commandExecution", id: "ic-intake", command: "ls", cwd: "/w", status: "inProgress" } } });
      out({ method: "item/completed", params: { threadId: thread, turnId: turn, item: { type: "commandExecution", id: "ic-intake", command: "ls", cwd: "/w", status: "completed", aggregatedOutput: "ok", exitCode: 0 } } });
      msg("tool done");
      return done("completed");
    }
    msg(`echo ${text}`);
    // FAKE_CODEX_USAGE=1: turn の終わりに使用量（thread/tokenUsage/updated）を出す（通しの test の「使用量が一覧に出る」用）
    if (process.env.FAKE_CODEX_USAGE === "1") out({ method: "thread/tokenUsage/updated", params: { threadId: thread, turnId: turn, tokenUsage: { total: { totalTokens: 2000 }, modelContextWindow: 200000 } } });
    return done("completed");
  }
  if (m.method === "turn/steer") {
    if (m.params.expectedTurnId !== turn) return out({ id: m.id, error: { code: -32000, message: "turn mismatch" } });
    out({ id: m.id, result: { turnId: turn } });
    msg(`steer ${m.params.input[0].text}`);
    return done("completed");
  }
  if (m.method === "turn/interrupt") {
    out({ id: m.id, result: {} });
    return done("interrupted");
  }
  if (m.id !== undefined && asks.has(m.id)) {
    asks.delete(m.id);
    msg(`reply ${JSON.stringify(m.result ?? m.error)}`);
    return done("completed");
  }
  if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: "unknown" } });
});
rl.on("close", () => process.exit(0));
