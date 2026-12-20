/**
 * Claude の worker の比べの台本（Issue #8）。偽の CLI が result の後に何をするかを替え、registry を通した口（Server と同じ）で終端の結果を見る。
 * 切り替え前の版（a9c18335）にもこの file だけを写せば動く。答えの取り直し: packages/agent-bridge で
 *   node --import tsx -e 'import("./test/plugins/claude/helpers/worker-parity.ts").then(async (m) => console.log(JSON.stringify(await m.capture(), null, 1)))'
 * 時間切れの場面だけは上限（TIMEOUT_MS）まで待つ。ほかは result の行を読んだ所で次へ進む。
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentHandle, type RunEnd } from "../../../../src/runtime/index.ts";
import { createClaudePlugin } from "../../../../src/plugins/claude/index.ts";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";

const TIMEOUT_MS = 4000;
const CLI = `
const ok = (t) => ({ type: "result", subtype: "success", is_error: false, session_id: "sid", result: t });
const bad = { type: "result", subtype: "success", is_error: true, session_id: "sid", result: "API Error: 529 Overloaded" };
const gone = { type: "result", subtype: "error_during_execution", is_error: true, session_id: "sid", errors: ["No conversation found with session ID: x"] };
const init = { type: "system", subtype: "init", session_id: "sid" };
const text = { type: "assistant", session_id: "sid", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "続き" }] } };
const w = (v) => new Promise((r) => process.stdout.write(JSON.stringify(v) + "\\n", r));
const hang = () => setInterval(() => {}, 1000);
const sig = () => { process.kill(process.pid, "SIGTERM"); hang(); };
// 裏の仕事の行（実物の形。fixtures/conversation/real-background-bash・real-resume-moved-to-background・real-subagent-background）
const sys = (subtype, more) => ({ type: "system", subtype, session_id: "sid", ...more });
const list = (...ids) => sys("background_tasks_changed", { tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash", description: "d" })) });
const start = (id, bg, type = "local_bash") => sys("task_started", { task_id: id, tool_use_id: "tu-" + id, task_type: type, is_backgrounded: bg, description: "d" });
const ends = (id, status = "completed") => [sys("task_updated", { task_id: id, patch: { status } }), sys("task_notification", { task_id: id, tool_use_id: "tu-" + id, status, summary: "s" })];
const all = async (...lines) => { for (const l of lines.flat()) await w(l); };
const FIRST = { // 途中の答えまで。どれも裏の仕事が 1 つ残る
  bash: () => all(init, list("k1"), start("k1", true), ok("途中の答え")),
  moved: () => all(init, start("k1", false), list("k1"), sys("task_updated", { task_id: "k1", patch: { is_backgrounded: true } }), ok("途中の答え")),
  agent: () => all(init, list("k1"), start("k1", true, "local_agent"), ok("途中の答え"), sys("task_progress", { task_id: "k1", description: "d" })),
  listOnly: () => all(init, list("k1"), ok("途中の答え")), // 始まりの知らせが無く、一覧にだけ在る
};
const UNTIL = { // 途中の答えの後、どこまで進むか
  wait: async () => {},
  ended: () => all(ends("k1"), list()),
  failed: () => all(ends("k1", "failed"), list()),
  updatedOnly: () => all(sys("task_updated", { task_id: "k1", patch: { status: "completed" } }), list()), // 終わりの知らせ（task_notification）が来ない
  next: () => all(ends("k1"), list(), init),
  final: () => all(ends("k1"), list(), init, text, ok("最後の答え")),
  inTurn: () => all(init, text, ends("k1"), list(), ok("最後の答え")), // 次の turn の中で終わる
  lost: () => all(init, text, ok("最後の答え")), // 終わりの知らせが来ないまま、次の turn が終わる
};
const END = { hang: async () => {}, exit0: async () => process.exit(0), exit1: async () => process.exit(1), signal: async () => sig() };
const steps = {
  "fg ok exit1": async () => { await all(init, start("k1", false), ends("k1"), ok("答え")); process.exit(1); }, // 前の仕事は turn の中で終わっている
  // 最後の答えの後に、次の turn ではない別の行が来る
  "late updated exit0": async () => { await all(init, start("k1", false), ends("k1"), ok("答え"), sys("task_updated", { task_id: "k1", patch: { status: "completed" } })); process.exit(0); },
  "late progress exit0": async () => { await all(init, ok("答え"), sys("task_progress", { task_id: "k9", description: "d" })); process.exit(0); },
  "late sub exit0": async () => { await all(init, ok("答え"), { ...text, parent_tool_use_id: "tu-k9" }); process.exit(0); },
  "late sub exit1": async () => { await all(init, ok("答え"), { ...text, parent_tool_use_id: "tu-k9" }); process.exit(1); },
  "late turn exit0": async () => { await all(init, ok("途中の答え"), init, text); process.exit(0); },
  "bad with task hang": async () => { hang(); await all(init, list("k1"), start("k1", true), bad); },
  "bad with task exit1": async () => { await all(init, list("k1"), start("k1", true), bad); process.exit(1); },
  "ok": async () => { await w(ok("答え")); },
  "ok exit1": async () => { await w(ok("答え")); process.exit(1); },
  "ok hang": async () => { hang(); await w(ok("答え")); },
  "ok signal": async () => { await w(ok("答え")); sig(); },
  "ok bad": async () => { await w(ok("途中の答え")); await w(bad); },
  "ok bad exit1": async () => { await w(ok("途中の答え")); await w(bad); process.exit(1); },
  "ok ok": async () => { await w(ok("途中の答え")); await w(init); await w(text); await w(ok("最後の答え")); },
  "ok turn hang": async () => { hang(); await w(ok("途中の答え")); await w(init); await w(text); },
  "ok turn crash": async () => { await w(ok("途中の答え")); await w(init); process.stderr.write("boom", () => process.exit(1)); },
  "ok other": async () => { await w(ok("答え")); await w({ type: "system", subtype: "x" }); },
  "bad ok": async () => { await w(bad); await w(init); await w(ok("最後の答え")); },
  "bad exit1": async () => { await w(bad); process.exit(1); },
  "bad hang": async () => { hang(); await w(bad); },
  "bad signal": async () => { await w(bad); sig(); },
  "gone exit1": async () => { await w(gone); process.exit(1); },
  "gone hang": async () => { hang(); await w(gone); },
  "none hang": async () => { hang(); await w(init); },
  "none exit1": async () => { process.stderr.write("boom", () => process.exit(1)); },
};
const asked = process.env.PARITY_STEPS;
if (steps[asked]) steps[asked]();
else { const [first, until, end] = asked.split(" "); if (end === "hang") hang(); await FIRST[first](); await UNTIL[until](); await END[end](); }
`;

/** on = この文字を含む行を読んだら止める（times 回目。既定 1） */
type Stop = { on: string; by: "close" | "abort"; times?: number };
async function run(exe: string, dir: string, steps: string, stop?: Stop, timeoutMs = 60_000): Promise<unknown> {
  const ctl = new AbortController();
  let handle: AgentHandle | undefined;
  let left = stop?.times ?? 1;
  const hooks = {
    onRawLine: (l: string) => {
      if (!stop || !l.includes(stop.on) || --left !== 0) return;
      setImmediate(() => { if (stop.by === "abort") ctl.abort(new Error("cap stop")); else void handle!.close(); });
    },
  };
  handle = createRegistry([createClaudePlugin({ findExecutable: async () => exe })]).create("claude", testDeps()).start({
    mode: "worker", cwd: dir, profileRef: "", modelValue: null, env: { PATH: process.env.PATH ?? "", PARITY_STEPS: steps },
    permissionPolicy: { mode: "default" }, input: { text: "p" }, timeoutMs, closeGraceMs: 500, hooks,
  }, ctl.signal);
  const ends: RunEnd[] = [];
  const turns: unknown[] = [];
  for await (const e of handle.events) { if (e.kind === "run_end") ends.push(e); else if (e.kind === "turn_end") turns.push(e.result); }
  const { outcome, finalText, error, timedOut, reason, providerSessionId } = ends[0]!.result;
  return JSON.parse(JSON.stringify({ ends: ends.length, turns, outcome, finalText, error, timedOut: timedOut || undefined, reason, providerSessionId })) as unknown;
}

type Scene = [steps: string, stop?: Stop, timeoutMs?: number];
const SCENES: Record<string, Scene> = {
  "W1 成功": ["ok"],
  "W2 成功の後に exit 1": ["ok exit1"],
  "W3 成功の後に終わらず時間切れ": ["ok hang", undefined, TIMEOUT_MS],
  "W4 成功の後に signal": ["ok signal"],
  "W5 成功の後に失敗の result": ["ok bad"],
  "W6 成功の後に失敗の result、exit 1": ["ok bad exit1"],
  "W7 成功の後の turn も成功": ["ok ok"],
  "W8 成功の後の turn の途中で時間切れ": ["ok turn hang", undefined, TIMEOUT_MS],
  "W9 成功の後の turn の途中で落ちる": ["ok turn crash"],
  "W10 成功の後に別の行": ["ok other"],
  "W11 失敗の result の後に close": ["bad hang", { on: '"result"', by: "close" }],
  "W12 失敗の result の後に abort": ["bad hang", { on: '"result"', by: "abort" }],
  "W13 失敗の result の後に signal": ["bad signal"],
  "W14 失敗の result の後に時間切れ": ["bad hang", undefined, TIMEOUT_MS],
  "W15 失敗の result の後に exit 1": ["bad exit1"],
  "W16 成功の result の後に close": ["ok hang", { on: '"result"', by: "close" }],
  "W17 result の前に close": ["none hang", { on: '"init"', by: "close" }],
  "W18 失敗の後の turn が成功": ["bad ok"],
  "W19 成功の後の turn の途中で close": ["ok turn hang", { on: '"assistant"', by: "close" }],
  "W20 会話が無い（result で）": ["gone exit1"],
  "W21 会話が無い result の後に close": ["gone hang", { on: '"result"', by: "close" }],
  "W22 result の前に時間切れ": ["none hang", undefined, TIMEOUT_MS],
  "W23 result の前に落ちる": ["none exit1"],
  // ---- 裏の仕事が残る間の途中の答え（終わりの知らせの前 / 後 / 次の turn の init の後 × 終わり方） ----
  ...Object.fromEntries(([["wait", "終わりの知らせの前", '"result"', 1], ["ended", "終わりの知らせの後", '"tasks":[]', 1], ["next", "次の turn の init の後", '"init"', 2]] as const).flatMap(([until, when, on, times]) => [
    [`K ${when}に時間切れ`, [`bash ${until} hang`, undefined, TIMEOUT_MS]],
    [`K ${when}に exit 1`, [`bash ${until} exit1`]],
    [`K ${when}に signal`, [`bash ${until} signal`]],
    [`K ${when}に exit 0`, [`bash ${until} exit0`]],
    [`K ${when}に close`, [`bash ${until} hang`, { on, times, by: "close" }]],
    [`K ${when}に abort`, [`bash ${until} hang`, { on, times, by: "abort" }]],
  ] as [string, Scene][])),
  // ---- 始まり・終わりの知らせの別の形 ----
  ...Object.fromEntries((["moved", "agent", "listOnly"] as const).flatMap((first) => [
    [`K ${{ moved: "途中で裏へ移った仕事", agent: "裏の subagent", listOnly: "一覧にだけ在る仕事" }[first]}が残る間に exit 1`, [`${first} wait exit1`]],
    [`K ${{ moved: "途中で裏へ移った仕事", agent: "裏の subagent", listOnly: "一覧にだけ在る仕事" }[first]}が終わった後に exit 1`, [`${first} ended exit1`]],
  ] as [string, Scene][])),
  "K 失敗で終わった裏の仕事の知らせの後に exit 1": ["bash failed exit1"],
  "K 終わりの知らせ（task_notification）が来ないまま exit 1": ["bash updatedOnly exit1"],
  "K 最後の答えの後に exit 1（仕事は全部終わっている）": ["bash final exit1"],
  "K 次の turn の中で仕事が終わり、最後の答えの後に exit 1": ["bash inTurn exit1"],
  "K 終わりの知らせの無いまま次の turn が終わり exit 1": ["bash lost exit1"],
  "K 終わりの知らせの無いまま次の turn が終わり exit 0": ["bash lost exit0"],
  "K turn の中で終わった前の仕事の後の答えで exit 1": ["fg ok exit1"],
  // ---- 最後の答えの後に別の行が来て、自分で普通に終わる（exit 0） ----
  "L 答えの後に、終わった仕事の遅れた知らせが来て exit 0": ["late updated exit0"],
  "L 答えの後に、始まりを見ていない仕事の途中の知らせが来て exit 0": ["late progress exit0"],
  "L 答えの後に、subagent の行が来て exit 0": ["late sub exit0"],
  "L 答えの後に、subagent の行が来て exit 1": ["late sub exit1"],
  "L 答えの後に、次の turn が始まって結果の無いまま exit 0": ["late turn exit0"],
  "K 終わりの知らせ（task_notification）が来ないまま exit 0": ["bash updatedOnly exit0"],
  "K 裏の subagent が残る間に exit 0": ["agent wait exit0"],
  // 同じ形（途中の答えの後に別の行、終わりの知らせ無し）で、普通に終わらなかった時は、途中の答えを成功にしない
  ...Object.fromEntries((["updatedOnly", "wait"] as const).flatMap((until) => {
    const [first, what, on] = until === "wait" ? ["agent", "裏の subagent が残る間に", '"task_progress"'] : ["bash", "終わりの知らせ（task_notification）が来ないまま", '"tasks":[]'];
    return [
      [`K ${what}時間切れ`, [`${first} ${until} hang`, undefined, TIMEOUT_MS]],
      [`K ${what} signal`, [`${first} ${until} signal`]],
      [`K ${what} close`, [`${first} ${until} hang`, { on, by: "close" }]],
      [`K ${what} abort`, [`${first} ${until} hang`, { on, by: "abort" }]],
    ] as [string, Scene][];
  })),
  "K 裏の仕事が残る失敗の result の後に close": ["bad with task hang", { on: '"result"', by: "close" }],
  "K 裏の仕事が残る失敗の result の後に exit 1": ["bad with task exit1"],
};

export const sceneNames = Object.keys(SCENES);
/** 並べて流す数（1 つの場面 = 偽の CLI 1 つ。混んだ機械で、起動の遅れを時間切れと取り違えない為） */
const LANES = 6;
/** 全部の場面を流す。上限まで待つ場面を先に始める */
export async function capture(): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-worker-parity-"));
  try {
    const exe = join(dir, "fake-claude");
    writeFileSync(exe, `#!/usr/bin/env node\n(async () => {${CLI}})();\n`);
    chmodSync(exe, 0o755);
    const todo = Object.entries(SCENES).sort(([, a], [, b]) => (b[2] ?? 0) - (a[2] ?? 0));
    const done: Record<string, unknown> = {};
    await Promise.all(Array.from({ length: LANES }, async () => {
      for (let next = todo.shift(); next; next = todo.shift()) { const [name, [steps, stop, ms]] = next; done[name] = await run(exe, dir, steps, stop, ms); }
    }));
    return Object.fromEntries(sceneNames.map((n) => [n, done[n]]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
