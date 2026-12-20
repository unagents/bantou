// 偽の `codex app-server`（JSON-RPC を 1 行 1 JSON で話す）。FAKE_MODE で振る舞いを変える。
// argv: [node, this, "app-server", ...]
import { createInterface } from "node:readline";
import { closeSync } from "node:fs";
const mode = process.env.FAKE_MODE ?? "normal";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
if (process.argv[2] !== "app-server") { process.stderr.write("no app-server\n"); process.exit(2); }
if (mode === "ignore-term") process.on("SIGTERM", () => {});
if (mode === "exit-soon") setTimeout(() => process.exit(3), 100);
if (mode === "stdin-closed") {
  // stdin（fd 0）だけを閉じて生き続ける（SIGTERM で終わる）
  closeSync(0);
  out({ method: "fake/stdinClosed" });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
let initialized = false;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return out({ id: m.id, result: { userAgent: "fake/0.177.4", extra: 1 } });
  if (m.method === "initialized") { initialized = true; out({ method: "fake/initializedSeen" }); return; }
  if (m.method === "thread/start") {
    out({ method: "thread/started", params: { thread: { id: "th-1" } } });
    return out({ id: m.id, result: { thread: { id: "th-1", unknownField: true }, model: "gpt-x" } });
  }
  if (m.method === "turn/start") {
    // 先に許可を聞き、答えを turn/completed に載せる
    out({ id: "srv-1", method: "item/commandExecution/requestApproval", params: { threadId: m.params.threadId, command: "ls" } });
    pendingTurn = m;
    return;
  }
  if (m.method === "silent") return; // 答えない（timeout の test）
  if (m.method === "die") process.exit(5);
  if (m.method === "ask-unknown") {
    out({ id: 77, method: "some/unknownRequest", params: {} });
    return out({ id: m.id, result: {} });
  }
  if (m.id === "srv-1" && pendingTurn) {
    const t = pendingTurn; pendingTurn = null;
    out({ id: t.id, result: { turn: { id: "tu-1" } } });
    out({ method: "turn/completed", params: { approval: m.result ?? m.error, initialized } });
    return;
  }
  if (m.id === 77) return out({ method: "fake/unknownAnswered", params: m });
  if (m.method === "turn/interrupt") return out({ id: m.id, error: { code: -32000, message: "no turn" } });
  if (m.id !== undefined && m.method) return out({ id: m.id, result: { echo: m.method } });
});
let pendingTurn = null;
process.stdout.write("not json\n");
out({ method: "brand/newNotification", params: { x: 1 } });
rl.on("close", () => { if (mode !== "ignore-term" && mode !== "ignore-close") process.exit(0); });
if (mode === "ignore-close" || mode === "ignore-term") setInterval(() => {}, 1000);
