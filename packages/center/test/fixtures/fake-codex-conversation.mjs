// 偽の `codex app-server`（X3 の supervisor の test 用）。turn の振る舞いは発言の文で変える:
//   "hold" = turn を開けたまま（steer・interrupt を待つ）、"ask" = 許可の request を出し、答えの decision を文で返す、"die" = 落ちる、
//   "turn-fail" = turn/start を error で断る（turn は始まらない）。
import { createInterface } from "node:readline";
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
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return out({ id: m.id, result: { userAgent: "fake/0.177.4" } });
  if (m.method === "initialized") return;
  if (m.method === "thread/start") {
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
    msg(`echo ${text}`);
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
