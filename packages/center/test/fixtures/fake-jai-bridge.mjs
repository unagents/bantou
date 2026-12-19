// 偽の JAI の橋（jai-agent-sdk の docs/contract-ipc.md の frame を 1 行 1 JSON で話す）。FAKE_MODE と発言の文で振る舞いを変える。
// argv: [node, this, ...]
import { createInterface } from "node:readline";
const mode = process.env.FAKE_MODE ?? "normal";
const write = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const frame = (kind, id, payload) => write({ protocolVersion: 1, kind, id, payload });
const ok = (id, result = {}) => frame("response", id, { ok: true, result });
const err = (id, code, message) => frame("response", id, { ok: false, error: { code, message } });
let hid = 0;
const event = (payload) => frame("event", `h-${++hid}`, payload);
const ask = (method, params) => { const id = `h-${++hid}`; frame("request", id, { method, params }); return id; };
if (mode === "ignore-term") process.on("SIGTERM", () => {});
if (mode === "exit-soon") setTimeout(() => process.exit(3), 100);
process.stderr.write("fake bridge diagnostics\n");

let greeted = false;
let started = null;
let model;
let turn = 0;
/** 今の run（{ id, seq, inputIds }）。 */
let run = null;
let holding = false;
/** 橋の request の frame id → 許可待ちの道具 */
const waiting = new Map();
const seen = new Set();
/** この process が実行した道具の数（再開で過去の道具を再実行しない事の確かめ） */
let toolRuns = 0;

const runEvent = (p) => { if (run) event({ ...p, runId: run.id, seq: run.seq++ }); };
const endRun = (p) => { runEvent({ ...p, inputIds: run?.inputIds ?? [] }); run = null; holding = false; };
const say = (text) => runEvent({ type: "text.delta", turnId: `t-${turn}`, text });
const complete = (text) => endRun({ type: "run.completed", text });
const runTool = (callId, toolName) => { toolRuns++; runEvent({ type: "tool.started", callId, toolName }); runEvent({ type: "tool.finished", callId, outcome: "ok" }); };

function input(id, p) {
  if (typeof p?.id !== "string" || typeof p?.text !== "string") return err(id, "invalidFrame", "bad input");
  if (seen.has(p.id)) return err(id, "duplicateId", "dup");
  if (p.text === "reject") return err(id, "queueFull", "full");
  seen.add(p.id);
  ok(id);
  if (run) {
    run.inputIds.push(p.id);
    runEvent({ type: "input.delivered", inputId: p.id });
    return say(`queued ${p.text}`);
  }
  if (p.text === "swallow") return;
  const n = ++turn;
  run = { id: `r-${n}`, seq: 0, inputIds: [p.id] };
  runEvent({ type: "run.started", inputIds: [p.id] });
  runEvent({ type: "turn.started", turnId: `t-${n}` });
  const text = p.text;
  const callId = `c-${n}`;
  if (text === "hold") { holding = true; return; }
  if (text === "die") process.exit(7);
  if (text === "ask" || text === "ask-nested") {
    runEvent({ type: "approval.required", callId, toolName: "shell", approvalId: `a-${n}`, generation: 1 });
    const args = text === "ask-nested" ? { command: "rm x", options: { a: 1, b: [true, null, { x: "y", z: 2 }] } } : { command: "rm x" };
    const fid = ask("permission.request", { runId: run.id, callId, approvalId: `a-${n}`, generation: 1, toolName: "shell", args, preview: "rm x" });
    waiting.set(fid, { callId, approvalId: `a-${n}`, generation: 1 });
    return;
  }
  if (text === "tool") { runTool(callId, "read"); say("read done"); return complete("read done"); }
  if (text === "fail") return endRun({ type: "run.failed", errors: ["[エラー] down"] });
  if (text === "expire") return endRun({ type: "run.failed", errors: ["[エラー] 403 Invalid API key"] });
  if (text === "limit") return endRun({ type: "run.limitReached", limit: "turns" });
  if (text === "params") {
    const c = started?.config ?? {};
    const body = JSON.stringify({ agent: c.agent ?? null, model: model ?? null, project: c.project ?? null, resume: started?.resume ?? null, systemPrompt: c.systemPrompt ?? null, cwd: c.cwd ?? null, mcp: Object.keys(c.mcpServers ?? {}), builtinTools: c.builtinTools ?? null, mode: started?.mode ?? null, hasCanUseTool: started?.hasCanUseTool ?? null, toolRuns });
    say(body);
    return complete(body);
  }
  if (text === "bad") { process.stdout.write("not json\n"); return; }
  if (text === "badframe") { write({ kind: "event", id: "h-x", payload: {} }); return; }
  if (text === "malformed") { runEvent({ type: "tool.started", callId: 5 }); say("after malformed"); return complete("after malformed"); }
  if (text === "unknown") { runEvent({ type: "brand.new", x: 1 }); ask("brand.method", {}); }
  if (text === "sub") {
    // サブエージェント 2 件が並んで動く（文は交互に来る）。終わってから main が集約する
    say("plan");
    const subText = (k, t) => runEvent({ type: "text.delta", turnId: `t-${k}`, subrunId: `s-${k}`, text: t });
    runEvent({ type: "subrun.started", subrunId: "s-91", role: "coder" });
    runEvent({ type: "subrun.started", subrunId: "s-92", role: "researcher" });
    runEvent({ type: "turn.started", turnId: "t-91", subrunId: "s-91" });
    runEvent({ type: "turn.started", turnId: "t-92", subrunId: "s-92" });
    subText(91, "code ");
    subText(92, "find ");
    runEvent({ type: "tool.started", callId: "c-91", toolName: "read", subrunId: "s-91" });
    runEvent({ type: "tool.finished", callId: "c-91", outcome: "ok", subrunId: "s-91" });
    subText(91, "done");
    subText(92, "done");
    runEvent({ type: "subrun.finished", subrunId: "s-91", role: "coder" });
    runEvent({ type: "subrun.finished", subrunId: "s-92", role: "researcher" });
    runEvent({ type: "turn.started", turnId: `t-${n}b` });
    say("merged");
    return complete("merged");
  }
  if (text === "nodelta") return complete("only final");
  say("echo ");
  say(text);
  return complete(`echo ${text}`);
}

function answer(f) {
  const w = waiting.get(f.id);
  if (!w) return;
  waiting.delete(f.id);
  const r = f.payload?.ok === true ? f.payload.result ?? {} : {};
  const matched = r.approvalId === w.approvalId && r.generation === w.generation;
  if (matched && r.behavior === "allow") {
    // 調査した core と同じく、updatedInput が在れば同値でも実行せずエラーにする。
    if (mode === "core-approval" && r.updatedInput != null) {
      runEvent({ type: "tool.finished", callId: w.callId, outcome: "error" });
      const text = "[エラー] 承認時の引数の変更には未対応のため実行しなかった";
      say(text);
      return complete(text);
    }
    runTool(w.callId, "shell");
    const text = r.updatedInput ? `allowed ${JSON.stringify(r.updatedInput)}` : "allowed";
    say(text);
    return complete(text);
  }
  runEvent({ type: "tool.finished", callId: w.callId, outcome: "denied" });
  const text = `denied ${matched ? r.message ?? "" : "mismatch"}`.trim();
  say(text);
  complete(text);
}

function request(id, method, p) {
  if (!greeted) {
    if (method !== "hello") return err(id, "notStarted", "hello first");
    if (mode === "no-hello") return;
    if (mode === "old-protocol" || !Array.isArray(p?.protocolVersions) || !p.protocolVersions.includes(1)) { err(id, "version", "no common version"); return process.exit(0); }
    greeted = true;
    return ok(id, { hostVersion: "fake-0.1", protocolVersion: mode === "wrong-version" ? 2 : 1, capabilities: [] });
  }
  if (!started) {
    if (method !== "start") return err(id, "notStarted", "start first");
    if (mode === "auth") return err(id, "internal", "資格情報がない");
    if (mode === "silent-start") return;
    if (typeof p?.config?.agent !== "string" || typeof p?.config?.cwd !== "string" || typeof p?.config?.builtinTools !== "boolean" || p?.mode !== "stream") return err(id, "invalidConfig", "bad config");
    if (mode === "resume-fail" && p.resume) return err(id, "resumeFailed", "no such session");
    started = p;
    model = p.config.model;
    const sessionId = p.resume ?? p.sessionId ?? "jc-1";
    ok(id, { sessionId });
    return event({ type: "query.ready", sessionId });
  }
  switch (method) {
    case "input": return input(id, p);
    case "endInput": return ok(id);
    case "interrupt": {
      if (run) {
        for (const fid of waiting.keys()) ask("callback.cancel", { target: fid });
        waiting.clear();
        endRun({ type: "run.cancelled" });
      }
      return ok(id, { stillQueued: [] });
    }
    case "configure":
      if (p?.change?.type !== "model") return err(id, "invalidConfig", "model only");
      if (run) return err(id, "busy", "busy");
      model = p.change.model ?? undefined;
      return ok(id);
    case "close":
      ok(id);
      event({ type: "query.closed", reason: "closed" });
      if (mode !== "ignore-term") process.exit(0);
      return;
    case "start": return err(id, "alreadyStarted", "once");
    default: return err(id, "unknownMethod", "unknown");
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim() === "") return;
  const f = JSON.parse(line);
  if (f.kind === "request") return request(f.id, f.payload?.method, f.payload?.params);
  if (f.kind === "response") return answer(f);
});
rl.on("close", () => { if (mode !== "ignore-term" && mode !== "ignore-close") process.exit(0); });
if (mode === "ignore-close" || mode === "ignore-term") setInterval(() => {}, 1000);
