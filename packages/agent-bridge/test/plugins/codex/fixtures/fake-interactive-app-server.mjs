// 偽の `codex app-server`（対話用）。env: FAKE_LOG（受けた request を jsonl で追記）、FAKE_STATE（crash の目印の dir）、FAKE_STARTED=1（turn/started を出す）、FAKE_SPLIT=ms（MODEL の agent message と turn/completed の間をあける。実機・負荷で別々の chunk になる順を決めて作る）。
// turn/start の text で振る舞いが変わる: TOOLCRASH = tool_call を出して 1 回だけ落ちる / CRASH = 1 回だけ落ちる / DIE = 毎回落ちる / SLOW = interrupt まで終わらない /
//   ASK・ASKQ・ASKHANG = 許可・質問の request を出して答えを agent message にする（HANG は答えを待つだけ）/ MODEL = turn/start の model を返す。
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const log = (v) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, JSON.stringify(v) + "\n");
log({ spawn: process.pid, argv: process.argv.slice(2) });
let turnSeq = 0;
let active = null; // { id, inputs: string[], timer, slow }
const text = (p) => (p.input ?? []).map((i) => i.text ?? "").join("");
// turn は並んで走ってよい（turn が終わる前に 2 つ目の turn/start が来ても、それぞれ終える）。active = 一番新しい turn
const msg = (t, a = active) => out({ method: "item/completed", params: { threadId: "th-1", turnId: a?.id, item: { type: "agentMessage", id: `m-${++turnSeq}`, text: t } } });
const complete = (status = "completed", a = active) => {
  if (a === active) active = null;
  if (a?.timer) clearTimeout(a.timer);
  out({ method: "turn/completed", params: { threadId: "th-1", turn: { id: a?.id, status } } });
};
const finishSoon = () => {
  const a = active;
  a.timer = setTimeout(() => { for (const t of a.inputs.splice(0)) msg(`echo:${t}`, a); complete("completed", a); }, 40);
};
let pendingAsk = null;
let goneTurn = null;
let refuseLeft = Number(process.env.FAKE_REFUSE_COUNT ?? 0);
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method) log({ method: m.method, params: m.params });
  if (m.method === "initialize") return out({ id: m.id, result: { userAgent: "fake/0.177.4" } });
  // FAKE_REJECT_MODEL=<id>: そのモデルでの thread/start・thread/resume を provider の断りで失敗させる
  if ((m.method === "thread/start" || m.method === "thread/resume") && process.env.FAKE_REJECT_MODEL && m.params?.model === process.env.FAKE_REJECT_MODEL) return out({ id: m.id, error: { code: -32000, message: `model ${m.params.model} is not available` } });
  if (m.method === "thread/start") {
    out({ id: m.id, result: { thread: { id: "th-1" }, model: "gpt-x" } });
    // FAKE_AUTO=1: 発言が無いのに相手が自分で turn を始める（status の cause: "output"）
    if (process.env.FAKE_AUTO) setTimeout(() => { out({ method: "turn/started", params: { threadId: "th-1", turn: { id: "tu-auto" } } }); out({ method: "item/completed", params: { threadId: "th-1", turnId: "tu-auto", item: { type: "agentMessage", id: "m-auto", text: "auto" } } }); out({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "tu-auto", status: "completed" } } }); }, 150);
    return;
  }
  if (m.method === "thread/resume" && process.env.FAKE_PRE_RESUME) out({ method: "item/completed", params: { threadId: "th-old", turnId: "tu-pre", item: { type: "agentMessage", id: "m-pre", text: "pre-resume" } } });
  if (m.method === "thread/resume") return out({ id: m.id, result: { thread: { id: m.params.threadId, turns: [] } } });
  if (m.method === "turn/start") {
    const t = text(m.params);
    // FAKE_REJECT_TURN_MODEL=<id>: そのモデルでの turn/start を provider の断りで失敗させる
    if (process.env.FAKE_REJECT_TURN_MODEL && m.params?.model === process.env.FAKE_REJECT_TURN_MODEL) return out({ id: m.id, error: { code: -32000, message: `model ${m.params.model} is not available` } });
    if (t === "FAIL") return out({ id: m.id, error: { code: -32000, message: "boom" } }); // turn/start の失敗
    if (t === "NOREPLY") return; // turn/start に答えない（止めた時の決着の test）
    if (t === "STARTED_ONLY") { // turn/start に答えないが、turn は始まり、文も出る
      active = { id: `tu-${++turnSeq}`, inputs: [], slow: true };
      out({ method: "turn/started", params: { threadId: "th-1", turn: { id: active.id } } });
      return msg("途中の文");
    }
    const id = `tu-${++turnSeq}`;
    active = { id, inputs: [] };
    out({ id: m.id, result: { turn: { id } } });
    if (process.env.FAKE_STARTED) out({ method: "turn/started", params: { threadId: "th-1", turn: { id } } });
    if (t === "DIE") process.exit(7);
    if (t === "CRASH") {
      const mark = join(process.env.FAKE_STATE ?? ".", "crashed");
      if (!existsSync(mark)) { writeFileSync(mark, "1"); process.exit(7); }
    }
    if (t === "TOOLCRASH") {
      out({ method: "item/started", params: { threadId: "th-1", turnId: id, item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/tmp", status: "inProgress" } } });
      const mark = join(process.env.FAKE_STATE ?? ".", "crashed-tool");
      if (!existsSync(mark)) { writeFileSync(mark, "1"); process.exit(7); }
    }
    if (t === "SLOW") { active.slow = true; return; }
    if (t === "MODEL") {
      msg(`model:${m.params.model ?? ""}`);
      const a = active, ms = Number(process.env.FAKE_SPLIT ?? 0);
      if (!ms) return complete();
      a.timer = setTimeout(() => complete("completed", a), ms);
      return;
    }
    if (t === "ASK" || t === "ASKQ" || t === "ASKHANG" || t.startsWith("ask:")) {
      pendingAsk = { hang: t === "ASKHANG" || t.startsWith("ask:") };
      return out(t === "ASKQ"
        ? { id: "a1", method: "item/tool/requestUserInput", params: { itemId: "i1", questions: [{ id: "q1", question: "Pick?" }] } }
        : { id: "a1", method: "item/commandExecution/requestApproval", params: { threadId: "th-1", itemId: "i1", command: "ls", cwd: "/tmp" } });
    }
    active.inputs.push(t);
    return finishSoon();
  }
  if (m.method === "turn/steer") {
    log({ steered: text(m.params) });
    // REFUSE = 走っている turn が無い断り（-32600）/ REFUSE_NEW = 断る直前に新しい turn が始まっている / SILENT = 答えない / REFUSE_OTHER = 別の code の断り / SILENT_END = 答えないまま turn を終える
    // FAKE_REFUSE_COUNT=n: 最初の n 個の追加の発言だけを断る（-32600）。走っている turn と、後の追加の発言は受ける
    // REFUSE・REFUSE_NEW の turn はもう終わっているので、同じ turn への後の追加も断る（本物と同じ）
    const st = text(m.params);
    if (refuseLeft > 0) { refuseLeft--; return out({ id: m.id, error: { code: -32600, message: "refused" } }); }
    if (st === "SILENT_END") return complete();
    if (m.params.expectedTurnId === goneTurn) return out({ id: m.id, error: { code: -32600, message: "refused" } });
    if (st === "REFUSE" || st === "REFUSE_NEW") goneTurn = m.params.expectedTurnId;
    if (st.startsWith("REFUSE") || st === "SILENT") {
      if (st === "SILENT") return;
      if (st === "REFUSE_NEW") out({ method: "turn/started", params: { threadId: "th-1", turn: { id: "tu-new" } } });
      return out({ id: m.id, error: { code: st === "REFUSE_OTHER" ? -32000 : -32600, message: "refused" } });
    }
    if (active) active.inputs.push(text(m.params));
    return out({ id: m.id, result: { turnId: active?.id } });
  }
  if (m.method === "turn/interrupt") {
    out({ id: m.id, result: {} });
    if (active) complete("interrupted");
    return;
  }
  if (m.id === "a1" && pendingAsk) {
    pendingAsk = null;
    log({ askAnswer: m.result ?? m.error });
    msg(`ask:${JSON.stringify(m.result ?? m.error)}`);
    return complete();
  }
  if (m.id !== undefined && m.method) return out({ id: m.id, result: {} });
});
rl.on("close", () => process.exit(0));
