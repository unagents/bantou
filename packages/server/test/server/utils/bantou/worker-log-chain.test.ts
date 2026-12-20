import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeRunOptions, ClaudeRunResult } from "../../../../server/utils/bantou/claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { hostWithRunner } from "../../../helpers/fake-claude";
import { dropStateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function rig(lines: string[], over: Partial<WorkerDeps> = {}) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-logchain-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2 },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
  };
  const host = hostWithRunner({
    run: async (o: ClaudeRunOptions): Promise<ClaudeRunResult> => {
      for (const l of lines) o.onLine?.(l);
      return { ok: true, sessionId: "22222222-2222-4222-8222-222222222222", resultText: "", structuredOutput: { lastType: "report", status: "success", content: "できた" }, durationMs: 1 };
    },
  }, config);
  await host.start();
  const sent: Array<{ to: string; body: CapMessage | CapReport }> = [];
  const logs: string[] = [];
  const deps: WorkerDeps = { config, agents: host, mcpUrl: () => "http://127.0.0.1:7902/mcp", sendToCap: async (to, body) => { sent.push({ to, body }); }, log: (m) => logs.push(m), ...over };
  const input: WorkerRunInput = { workerId: "w-log1", dir: join(ws, "cap-main", "w-log1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/center", model: "sonnet", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "x" };
  const logFile = join(ws, "cap-main", "jsonl", "w-log1.jsonl");
  return { deps, input, sent, logs, logFile, cleanup: async () => { host.stop(); dropStateStore(ws); await rm(ws, { recursive: true, force: true }); } };
}

test("worker log: 遅い書き込みでも、終わった時には最後の行まで file に在る（終わる前に待つ）", async () => {
  const lines = Array.from({ length: 20 }, (_, i) => `{"n":${i}}`);
  const r = await rig(lines, { logWrite: async (f, t) => { await sleep(15); await appendFile(f, t); } });
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    const got = (await readFile(r.logFile, "utf8")).split("\n").filter((l) => l.startsWith("{"));
    assert.deepEqual(got, lines, "全部の行が、順どおりに在る");
    assert.equal(r.sent.length, 1);
  } finally { await r.cleanup(); }
});

test("worker log: 溜まりが上限を越えたら捨て、捨てた行数を 1 行だけ残す。結果は減らさず、止まった書き込みでも終わりは上限の時間で進む", async () => {
  const lines = Array.from({ length: 50 }, (_, i) => `{"n":${i}}`); // 1 行 ${"{"n":0}\n"} は 8〜9 byte
  const written: string[] = [];
  let first = true;
  const r = await rig(lines, {
    logLimits: { pendingMaxBytes: 40, drainLimitMs: 200 },
    // 最初の書き込みが止まったまま（disk の停止）。note の書き込みも止まる
    logWrite: (_f, t) => { written.push(t); return first ? ((first = false), new Promise<void>(() => {})) : new Promise<void>(() => {}); },
  });
  try {
    const t0 = Date.now();
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.ok(Date.now() - t0 < 5000, "止まった書き込みでも終わりが進む");
    assert.equal(r.sent.length, 1, "結果は 1 回送られる");
    assert.equal((r.sent[0]?.body as CapReport).status, "success");
    const drop = r.logs.filter((m) => m.includes("捨てた行="));
    assert.equal(drop.length, 1, "捨てた件数の log は 1 行だけ");
    const n = Number(/捨てた行=(\d+)/.exec(drop[0] ?? "")?.[1]);
    assert.ok(n > 0 && n < 50);
  } finally { await r.cleanup(); }
});

test("worker log: 書き込みが速ければ何も捨てない（上限の中）", async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `{"n":${i}}`);
  const r = await rig(lines);
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    const got = (await readFile(r.logFile, "utf8")).split("\n").filter((l) => l.startsWith("{"));
    assert.deepEqual(got, lines);
    assert.equal(r.logs.filter((m) => m.includes("捨てた行=")).length, 0);
  } finally { await r.cleanup(); }
});
