// worker の 1 run 用の偽の `codex app-server`。FAKE_MODE で振る舞いを変える。argv: [node, this, "app-server", ...]
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
const mode = process.env.FAKE_MODE ?? "ok";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const log = (v) => process.env.FAKE_LOG && process.stderr.write("");
const text = process.env.FAKE_TEXT ?? "done";
if (process.argv[2] !== "app-server") process.exit(2);
if (process.env.FAKE_PIDFILE) (await import("node:fs")).writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
if (mode === "grandchild") {
  const g = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  (await import("node:fs")).writeFileSync(process.env.FAKE_GCFILE, String(g.pid));
}
if (process.env.FAKE_ARGVFILE) (await import("node:fs")).writeFileSync(process.env.FAKE_ARGVFILE, JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR + "\n");
if (mode === "orphan") {
  // leader は stdin が閉じたら終わる。孫は同じ process group に残り、SIGTERM を無視する
  const g = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: "ignore" });
  (await import("node:fs")).writeFileSync(process.env.FAKE_GCFILE, String(g.pid));
}
const err = (id, code, message, data) => out({ id, error: { code, message, data } });
let threadId = "th-1";
const completed = (turn) => out({ method: "turn/completed", params: { threadId, turn } });
const agent = (t) => out({ method: "item/completed", params: { item: { type: "agentMessage", id: "a1", text: t } } });
let turnReq = null;
// fail-linger: 失敗の turn を返した後、FAKE_RELEASE の file が出来るまで終わらない（子を止める間に close を入れる test 用）
if (mode === "fail-linger") {
  process.on("SIGTERM", () => {});
  const { existsSync } = await import("node:fs");
  setInterval(() => { if (existsSync(process.env.FAKE_RELEASE)) process.exit(0); }, 10);
}
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") { if (mode === "no-init") return; return out({ id: m.id, result: { userAgent: "fake" } }); }
  if (m.method === "initialized") return;
  if (m.method === "model/list") {
    if (mode === "no-method") return err(m.id, -32601, "method not found");
    if (mode === "ml-silent") return;
    const c = m.params?.cursor;
    if (!c) return out({ id: m.id, result: { data: [{ id: "a", model: "a", displayName: "A" }, { id: "h", model: "h", displayName: "H", hidden: true }], nextCursor: "p2" } });
    return out({ id: m.id, result: { data: [{ id: "b", model: "b", displayName: "B" }], nextCursor: null } });
  }
  if (m.method === "thread/start" || m.method === "thread/resume") {
    if (mode === "auth-thread") return err(m.id, -32000, "unauthorized", { codexErrorInfo: "unauthorized" });
    process.env.FAKE_THREADECHO && (await import("node:fs")).writeFileSync(process.env.FAKE_THREADECHO, JSON.stringify({ method: m.method, params: m.params }));
    if (m.method === "thread/resume" && mode === "auth-resume") return err(m.id, -32000, "unauthorized", { codexErrorInfo: "unauthorized" });
    if (m.method === "thread/resume" && mode === "no-thread") return err(m.id, -32600, "no rollout found");
    if (m.method === "thread/resume") process.stderr.write("");
    if (m.method === "thread/resume") threadId = m.params.threadId;
    return out({ id: m.id, result: { thread: { id: threadId } } });
  }
  if (m.method === "turn/start") {
    process.env.FAKE_ECHO && (await import("node:fs")).writeFileSync(process.env.FAKE_ECHO, JSON.stringify(m.params));
    if (mode === "bad-model") return err(m.id, -32000, "model not supported");
    if (mode === "auth-turn") return err(m.id, -32000, "unauthorized", { codexErrorInfo: "unauthorized" });
    if (mode === "crash") process.exit(7);
    if (mode === "silent-turn") return;
    out({ id: m.id, result: { turn: { id: "tu-1" } } });
    if (mode === "child") {
      // 子の thread（subagent）の turn が、親の turn の途中で終わる。子の文・使用量・error は親の物ではない
      const child = "th-child";
      const usage = (t, totalTokens) => out({ method: "thread/tokenUsage/updated", params: { threadId: t, tokenUsage: { total: { totalTokens }, modelContextWindow: 1000 } } });
      out({ method: "turn/started", params: { threadId: child, turn: { id: "tu-c" } } });
      out({ method: "item/completed", params: { threadId, item: { type: "agentMessage", id: "a1", text } } });
      usage(threadId, 500);
      out({ method: "item/completed", params: { threadId: child, item: { type: "agentMessage", id: "c1", text: "子の文" } } });
      usage(child, 10);
      out({ method: "error", params: { threadId: child, willRetry: false, error: { message: "子の error", codexErrorInfo: "unauthorized" } } });
      out({ method: "turn/completed", params: { threadId: child, turn: { id: "tu-c", status: "failed", error: { message: "子の失敗" } } } });
      return completed(process.env.FAKE_PARENT_FAILS ? { id: "tu-1", status: "failed", error: { message: "親の失敗" } } : { id: "tu-1", status: "completed" });
    }
    if (mode === "hang" || mode === "grandchild" || mode === "exit-race-hang") return;
    if (mode === "fail" || mode === "fail-linger") return completed({ id: "tu-1", status: "failed", error: { message: "boom" } });
    if (mode === "auth-fail") return completed({ id: "tu-1", status: "failed", error: { message: "x", codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } } });
    if (mode === "exit-race") { agent(text); completed({ id: "tu-1", status: "completed" }); return process.exit(0); }
    if (mode.startsWith("ask-")) {
      const kinds = { "ask-cmd": ["item/commandExecution/requestApproval", {}], "ask-file": ["item/fileChange/requestApproval", {}], "ask-perm": ["item/permissions/requestApproval", { permissions: { network: true } }], "ask-q": ["item/tool/requestUserInput", { questions: [] }], "ask-legacy": ["execCommandApproval", {}], "ask-unknown": ["foo/unknown", {}], "ask-elic": ["mcpServer/elicitation/request", {}] };
      turnReq = m;
      const [method, params] = kinds[mode.replace(/-deny$/, "")];
      return out({ id: "srv-1", method, params });
    }
    // FAKE_GATE: その file が出来るまで終わらない（途中の場面の test 用）
    if (process.env.FAKE_GATE) { const fs = await import("node:fs"); while (!fs.existsSync(process.env.FAKE_GATE)) await new Promise((r) => setTimeout(r, 20)); }
    out({ method: "turn/started", params: {} });
    agent(text);
    return completed({ id: "tu-1", status: "completed" });
  }
  if (m.method === "turn/interrupt") return out({ id: m.id, result: {} });
  if (m.id === "srv-1") {
    process.env.FAKE_ANSWERFILE && (await import("node:fs")).writeFileSync(process.env.FAKE_ANSWERFILE, JSON.stringify({ result: m.result, error: m.error }));
    if (mode.endsWith("-deny")) return completed({ id: "tu-1", status: "failed", error: { message: "declined" } });
    agent(text);
    return completed({ id: "tu-1", status: "completed" });
  }
});
if (mode === "orphan") rl.on("close", () => process.exit(0));
