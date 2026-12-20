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
const steps = {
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
steps[process.env.PARITY_STEPS]();
`;

type Stop = { on: '"result"' | '"init"' | '"assistant"'; by: "close" | "abort" };
async function run(exe: string, dir: string, steps: string, stop?: Stop, timeoutMs = 60_000): Promise<unknown> {
  const ctl = new AbortController();
  let handle: AgentHandle | undefined;
  let stopped = false;
  const hooks = {
    onRawLine: (l: string) => {
      if (!stop || stopped || !l.includes(stop.on)) return;
      stopped = true;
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

const SCENES: Record<string, [steps: string, stop?: Stop, timeoutMs?: number]> = {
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
};

export const sceneNames = Object.keys(SCENES);
/** 並べて流す数（1 つの場面 = 偽の CLI 1 つ。混んだ機械で、起動の遅れを時間切れと取り違えない為） */
const LANES = 4;
/** 全部の場面を流す。上限まで待つ場面を先に始める */
export async function capture(): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-worker-parity-"));
  try {
    const exe = join(dir, "fake-claude");
    writeFileSync(exe, `#!/usr/bin/env node\n${CLI}`);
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
