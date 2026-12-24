// #85: 同じ cap の同じ requestId の launch は 1 回だけ起こす（稼働済み・終了済みの再送）。requestId は記録に残り、reply の起こし直しでも持ち回る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeRunOptions, ClaudeRunResult } from "../../../../server/utils/bantou/claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { hostWithRunner } from "../../../helpers/fake-claude";
import { dropStateStore, stateStore } from "../../../../server/utils/bantou/state";
import type { Tracker } from "../../../../server/utils/bantou/tracker";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

interface Rig {
  ws: string;
  runs: ClaudeRunOptions[];
  sent: Array<{ to: string; body: CapMessage | CapReport }>;
  logs: string[];
  deps: WorkerDeps;
  input(workerId: string, requestId?: string, cap?: string): WorkerRunInput;
  cleanup(): Promise<void>;
}

const okResult = (): ClaudeRunResult => ({
  ok: true,
  sessionId: "22222222-2222-4222-8222-222222222222",
  resultText: "",
  structuredOutput: { lastType: "report", status: "success", content: "できた" },
  durationMs: 1,
});

async function rig(): Promise<Rig> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-worker-reqid-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2 },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
  };
  const runs: ClaudeRunOptions[] = [];
  const host = hostWithRunner({ run: async (o) => { runs.push(o); return okResult(); } }, config);
  await host.start();
  const sent: Rig["sent"] = [];
  const logs: string[] = [];
  const deps: WorkerDeps = {
    config,
    agents: host,
    mcpUrl: () => "http://127.0.0.1:7902/mcp",
    sendToCap: async (to, body) => { sent.push({ to, body }); },
    makeTracker: (): Tracker => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: (m) => { logs.push(m); },
  };
  const input = (workerId: string, requestId?: string, cap = "cap-main"): WorkerRunInput => ({
    workerId,
    dir: join(ws, cap, workerId),
    parentId: cap,
    ws: "ws://127.0.0.1:1/center",
    model: "sonnet",
    ...(requestId !== undefined ? { requestId } : {}),
    mode: "new",
    sessionId: "11111111-1111-4111-8111-111111111111",
    prompt: "やること",
  });
  return { ws, runs, sent, logs, deps, input, cleanup: async () => { host.stop(); dropStateStore(ws); await rm(ws, { recursive: true, force: true }); } };
}

test("worker requestId: 終わった launch と同じ requestId の launch（別の worker）は起こさず、report も記録も増やさない", async () => {
  const r = await rig();
  try {
    await createWorkerJob(r.deps, r.input("w-req1", "req-1"), "launch").start();
    assert.equal(r.runs.length, 1);
    assert.equal(r.sent.length, 1);
    const st = (await stateStore(r.ws).findByWorkerId("w-req1"))?.state;
    assert.equal(st?.request_id, "req-1");

    await createWorkerJob(r.deps, r.input("w-req2", "req-1"), "launch").start();
    assert.equal(r.runs.length, 1, "2 回目は起こさない");
    assert.equal(r.sent.length, 1, "2 回目の report は送らない");
    assert.equal(await stateStore(r.ws).findByWorkerId("w-req2"), undefined);
    assert.ok(r.logs.some((m) => m.includes("同じ requestId の launch は起こさない") && m.includes("w-req1")));
  } finally { await r.cleanup(); }
});

test("worker requestId: 別の requestId・別の cap・requestId 無しの launch は今まで通り起こす", async () => {
  const r = await rig();
  try {
    await createWorkerJob(r.deps, r.input("w-req1", "req-1"), "launch").start();
    await createWorkerJob(r.deps, r.input("w-req2", "req-2"), "launch").start();
    await createWorkerJob(r.deps, r.input("w-req3", "req-1", "cap-other"), "launch").start();
    await createWorkerJob(r.deps, r.input("w-req4"), "launch").start();
    await createWorkerJob(r.deps, r.input("w-req5"), "launch").start();
    assert.equal(r.runs.length, 5);
    assert.equal(r.sent.length, 5);
    assert.equal((await stateStore(r.ws).findByWorkerId("w-req4"))?.state.request_id, undefined);
  } finally { await r.cleanup(); }
});

test("worker requestId: reply の起こし直しは止めず、記録の requestId を持ち回る（その後の同じ requestId の launch も起こさない）", async () => {
  const r = await rig();
  try {
    await createWorkerJob(r.deps, r.input("w-req1", "req-1"), "launch").start();
    const hit = (await stateStore(r.ws).findByWorkerId("w-req1"))!;
    const again = resumeInput(hit, "続き");
    assert.equal(again.requestId, "req-1");
    await createWorkerJob(r.deps, again, "reply").start();
    assert.equal(r.runs.length, 2, "reply は起こす");
    assert.equal((await stateStore(r.ws).findByWorkerId("w-req1"))?.state.request_id, "req-1");

    await createWorkerJob(r.deps, r.input("w-req2", "req-1"), "launch").start();
    assert.equal(r.runs.length, 2);
    assert.equal(r.sent.length, 2);
  } finally { await r.cleanup(); }
});
