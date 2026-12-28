// 偽の JAI の会話の子 process（session-child.ts の代わり。親子の 1 行 1 JSON を話す）。FAKE_MODE と発言の文で振る舞いを変える。
// 親 → 子: {op:start|input|interrupt|setModel|permit|close}。子 → 親: {t:event|permission|cancel|result|error|end}。event は SDK の JaiEvent の形（道具の id は toolUseID）。
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const mode = process.env.FAKE_MODE ?? "normal";
const write = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const event = (e) => write({ t: "event", event: e });
if (mode === "ignore-term") process.on("SIGTERM", () => {});
if (mode === "exit-soon") setTimeout(() => process.exit(3), 100);
process.stderr.write("fake session diagnostics\n");
if (mode === "stdin-closed") {
  // stdin（fd 0）だけを閉じて生き続ける（SIGTERM で終わる）。閉じた後に印の event を 1 つ出す（親はこれを待ってから書く）
  closeSync(0);
  event({ type: "fake.stdinClosed" });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

let started = null;
let model;
let turn = 0;
let pid = 0;
/** 今の run（{ id, seq, inputIds }）。 */
let run = null;
/** 許可の問いの id → 許可待ちの道具 */
const waiting = new Map();
const seen = new Set();
/** この process が実行した道具の数（再開で過去の道具を再実行しない事の確かめ） */
let toolRuns = 0;

/** FAKE_RECORDS = 会話の記録の一覧の file。在れば本物と同じに振る舞う: 記録は run の始まりに出来、記録の無い会話は続けられない。会話の id は process ごとに別。 */
const records = process.env.FAKE_RECORDS;
let sid = "jc-1";
const hasRecord = (id) => existsSync(records) && readFileSync(records, "utf8").split("\n").includes(id);
/** FAKE_INPUT_IDS = 保存済みの発言の id の file（1 行 = 会話の id、tab、発言の id）。在れば本物と同じに、再開した会話へ保存済みの id の発言が来たら queueFull で拒む（#195）。 */
const inputIdsFile = process.env.FAKE_INPUT_IDS;
let savedInputIds = new Set();

const runEvent = (p) => { if (run) event({ ...p, runId: run.id, seq: run.seq++ }); };
const endRun = (p) => { runEvent({ ...p, inputIds: run?.inputIds ?? [] }); run = null; };
const say = (text) => runEvent({ type: "text.delta", turnId: `t-${turn}`, text });
const complete = (text) => endRun({ type: "run.completed", text });
const runTool = (toolUseID, toolName) => { toolRuns++; runEvent({ type: "tool.started", toolUseID, toolName }); runEvent({ type: "tool.finished", toolUseID, outcome: "ok" }); };
const fatal = (kind, code, message) => { write({ t: "error", kind, ...(code ? { code } : {}), message }); write({ t: "end" }); process.exit(1); };

function start(o) {
  if (started) return fatal("internal", undefined, "Session already started or closed");
  if (mode === "auth") return fatal("protocol", "internal", "資格情報がない");
  if (mode === "silent-start") return;
  if (typeof o?.agent !== "string" || !o.agent || typeof o?.cwd !== "string" || typeof o?.builtinTools !== "boolean") return fatal("internal", "invalidConfig", "bad config");
  if (records && o.resume && !hasRecord(o.resume)) return fatal("internal", "resumeFailed", "resumeFailed: no record");
  if (mode === "resume-fail" && o.resume) return fatal("protocol", "resumeFailed", "no such session");
  started = o;
  model = o.model;
  sid = o.resume ?? o.sessionId ?? (records ? `jc-${process.pid}` : "jc-1");
  if (inputIdsFile && o.resume && existsSync(inputIdsFile)) {
    savedInputIds = new Set(readFileSync(inputIdsFile, "utf8").split("\n").filter((l) => l.startsWith(`${sid}\t`)).map((l) => l.slice(sid.length + 1)));
  }
  event({ type: "query.ready", sessionId: sid });
}

function input(p) {
  if (!started || typeof p.id !== "string" || typeof p.text !== "string") return fatal("internal", undefined, "Invalid input or session state");
  if (savedInputIds.has(p.id)) return fatal("protocol", "queueFull", "queueFull: saved input id");
  if (seen.has(p.id)) return;
  seen.add(p.id);
  if (inputIdsFile) appendFileSync(inputIdsFile, `${sid}\t${p.id}\n`);
  if (run) {
    run.inputIds.push(p.id);
    runEvent({ type: "input.delivered", inputId: p.id });
    return say(`queued ${p.text}`);
  }
  if (p.text === "swallow") return;
  if (p.text === "die-early") process.exit(8); // run の始まりの前に落ちる
  const n = ++turn;
  run = { id: `r-${n}`, seq: 0, inputIds: [p.id] };
  if (records) appendFileSync(records, `${sid}\n`);
  runEvent({ type: "run.started", inputIds: [p.id] });
  runEvent({ type: "turn.started", turnId: `t-${n}` });
  const text = p.text;
  const toolUseID = `c-${n}`;
  if (text === "hold") return;
  if (text === "command") {
    // 道具の command（本物と同じく、別の process group で動く）。pid を文で知らせ、終わらない
    runEvent({ type: "tool.started", toolUseID, toolName: "shell" });
    const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
    c.unref();
    return say(String(c.pid));
  }
  if (text === "die") process.exit(7);
  if (text === "fatal") return fatal("exited", undefined, "host exited");
  if (text === "fatal-at") { write({ t: "error", kind: "internal", message: "status 401 Unauthorized /home/victim/LEAKMARK", at: "query" }); write({ t: "end" }); process.exit(1); }
  if (text === "askq" || text.startsWith("ask:question")) {
    runEvent({ type: "approval.required", toolUseID, toolName: "AskUserQuestion" });
    const id = `p-${++pid}`;
    waiting.set(id, { toolUseID });
    return write({ t: "permission", id, toolName: "AskUserQuestion", input: { questions: [{ question: "Which?" }] }, toolUseID, runId: run.id, preview: "Which?" });
  }
  if (text === "ask" || text === "ask-nested" || text.startsWith("ask:")) {
    runEvent({ type: "approval.required", toolUseID, toolName: "shell" });
    const args = text === "ask-nested" ? { command: "rm x", options: { a: 1, b: [true, null, { x: "y", z: 2 }] } } : { command: "rm x" };
    const id = `p-${++pid}`;
    waiting.set(id, { toolUseID });
    return write({ t: "permission", id, toolName: "shell", input: args, toolUseID, runId: run.id, preview: "rm x" });
  }
  if (text === "tool") { runTool(toolUseID, "read"); say("read done"); return complete("read done"); }
  if (text === "fail") return endRun({ type: "run.failed", errors: ["[エラー] down"] });
  if (text === "expire") return endRun({ type: "run.failed", errors: ["[エラー] 403 Invalid API key"] });
  if (text === "limit") return endRun({ type: "run.limitReached", limit: "turns" });
  if (text === "params") {
    const c = started ?? {};
    const body = JSON.stringify({ agent: c.agent ?? null, model: model ?? null, project: c.project ?? null, resume: c.resume ?? null, systemPrompt: c.systemPrompt ?? null, instructions: c.instructions ?? null, cwd: c.cwd ?? null, mcp: Object.keys(c.mcpServers ?? {}), mcpServers: c.mcpServers ?? {}, builtinTools: c.builtinTools ?? null, mode: c.mode ?? null, addon: process.env.JAI_ADDON_PATH ?? null, toolRuns });
    say(body);
    return complete(body);
  }
  if (text === "bad") { process.stdout.write("not json\n"); return; }
  if (text === "badframe") { write({ x: 1 }); return; }
  if (text === "malformed") { runEvent({ type: "tool.started", toolUseID: 5 }); say("after malformed"); return complete("after malformed"); }
  if (text === "unknown") { runEvent({ type: "brand.new", x: 1 }); write({ t: "brand-new", x: 1 }); }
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
    runEvent({ type: "tool.started", toolUseID: "c-91", toolName: "read", subrunId: "s-91" });
    runEvent({ type: "tool.finished", toolUseID: "c-91", outcome: "ok", subrunId: "s-91" });
    subText(91, "done");
    subText(92, "done");
    runEvent({ type: "subrun.finished", subrunId: "s-91", role: "coder" });
    runEvent({ type: "subrun.finished", subrunId: "s-92", role: "researcher" });
    runEvent({ type: "turn.started", turnId: `t-${n}b` });
    say("merged");
    return complete("merged");
  }
  if (text === "credit") return endRun({ type: "run.failed", errors: ["[エラー] 403 Forbidden: daily credit limit"] });
  if (text === "forbidden") return endRun({ type: "run.failed", errors: ["[エラー] 403 Forbidden: usage limit"] });
  if (text === "think-frag") { say("<th"); say("ink>reason</th"); say("ink>answer"); return complete("<think>reason</think>answer"); }
  if (text.startsWith("usage:")) {
    // 使用量の行は、run の終わりの後に来る
    complete("used");
    const v = text.slice(6);
    return write({ t: "usage", report: v === "none" ? { measured: false, runModel: model ?? null, runAgeMs: 1 } : v === "bad" ? { measured: true, usedTokens: "x", runModel: null, runAgeMs: 1 } : { measured: true, usedTokens: Number(v), runModel: model ?? null, runAgeMs: 1 } });
  }
  if (text.startsWith("say:")) { say(text.slice(4)); return complete(text.slice(4)); }
  if (text === "nodelta") return complete("only final");
  if (mode === "contract") { say(`echo:${text}`); return complete(`echo:${text}`); }
  say("echo ");
  say(text);
  return complete(`echo ${text}`);
}

function permit(p) {
  const r = p.result ?? {};
  // 待ちを消したあと（interrupt の cancel）に届く deny も記録する
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify({ askAnswer: r, id: p.id }) + "\n");
  const w = waiting.get(p.id);
  if (!w) return;
  waiting.delete(p.id);
  if (r.behavior === "allow") {
    // 調査した core と同じく、updatedInput が在れば同値でも実行せずエラーにする。
    if (mode === "core-approval" && r.updatedInput != null) {
      runEvent({ type: "tool.finished", toolUseID: w.toolUseID, outcome: "error" });
      const text = "[エラー] 承認時の引数の変更には未対応のため実行しなかった";
      say(text);
      return complete(text);
    }
    runTool(w.toolUseID, "shell");
    const text = r.updatedInput ? `allowed ${JSON.stringify(r.updatedInput)}` : "allowed";
    say(text);
    return complete(text);
  }
  runEvent({ type: "tool.finished", toolUseID: w.toolUseID, outcome: "denied" });
  const text = `denied ${r.message ?? ""}`.trim();
  say(text);
  complete(text);
}

function command(m) {
  switch (m.op) {
    case "start": return start(m.options);
    case "input": return input(m);
    case "permit": return permit(m);
    case "interrupt": {
      if (run) {
        for (const id of waiting.keys()) write({ t: "cancel", id });
        waiting.clear();
        endRun({ type: "run.cancelled" });
      }
      return write({ t: "result", rid: m.rid, ok: true });
    }
    case "setModel":
      if (mode === "model-fail") return write({ t: "result", rid: m.rid, ok: false, kind: "internal", code: "invalidConfig", message: "bad model" });
      if (run) return write({ t: "result", rid: m.rid, ok: false, kind: "internal", code: "busy", message: "busy" });
      model = m.model ?? undefined;
      return write({ t: "result", rid: m.rid, ok: true });
    case "close":
      write({ t: "end" });
      if (mode !== "ignore-term") process.exit(0);
      return;
    default:
      return fatal("internal", undefined, "Unknown session command");
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim() === "") return;
  command(JSON.parse(line));
});
rl.on("close", () => { if (mode !== "ignore-term" && mode !== "ignore-close") process.exit(0); });
if (mode === "ignore-close" || mode === "ignore-term") setInterval(() => {}, 1000);
