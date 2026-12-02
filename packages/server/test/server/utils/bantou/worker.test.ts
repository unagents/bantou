import { test } from "node:test";
import assert from "node:assert/strict";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeRunOptions, ClaudeRunResult } from "../../../../server/utils/bantou/claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { WORKER_GUIDE } from "../../../../server/utils/bantou/prompts";
import { WORKER_SCHEMA_JSON, type CapMessage, type CapReport } from "../../../../server/utils/bantou/result";
import type { AgentRunner } from "../../../../server/utils/bantou/runner";
import { readState } from "../../../../server/utils/bantou/state";
import type { Tracker, TrackerOptions } from "../../../../server/utils/bantou/tracker";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

interface Rig {
  ws: string;
  runs: ClaudeRunOptions[];
  sent: Array<{ to: string; body: CapMessage | CapReport }>;
  trackers: Array<{ opts: TrackerOptions; touched: number; closed: boolean; refreshed: number }>;
  deps: WorkerDeps;
  input: WorkerRunInput;
  cleanup(): Promise<void>;
}

async function rig(run: (o: ClaudeRunOptions) => Promise<ClaudeRunResult>, over: Partial<Config["session"]> = {}): Promise<Rig> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-worker-test-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2, ...over },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
  };
  const runs: ClaudeRunOptions[] = [];
  const runner: AgentRunner = {
    run: (o) => {
      runs.push(o);
      return run(o);
    },
  };
  const sent: Rig["sent"] = [];
  const trackers: Rig["trackers"] = [];
  const deps: WorkerDeps = {
    config,
    runner,
    mcpUrl: () => "http://127.0.0.1:7902/mcp",
    sendToCap: async (to, body) => {
      sent.push({ to, body });
    },
    makeTracker: (opts): Tracker => {
      const t = { opts, touched: 0, closed: false, refreshed: 0 };
      trackers.push(t);
      return { touch: () => void t.touched++, refresh: () => void t.refreshed++, close: () => void (t.closed = true) };
    },
    log: () => {},
  };
  const input: WorkerRunInput = {
    workerId: "w-test1",
    dir: join(ws, "workers", "w-test1"),
    parentId: "cap-main",
    ws: "ws://127.0.0.1:1/center",
    model: "sonnet",
    mode: "new",
    sessionId: "11111111-1111-4111-8111-111111111111",
    prompt: "やること",
  };
  return { ws, runs, sent, trackers, deps, input, cleanup: () => rm(ws, { recursive: true, force: true }) };
}

const okResult = (so: unknown, sessionId = "22222222-2222-4222-8222-222222222222"): ClaudeRunResult => ({
  ok: true,
  sessionId,
  resultText: "",
  structuredOutput: so,
  durationMs: 1,
});

test("worker: launch の worker を起こし、report（success）を parent-id へ session-id 無しで返す。state.json を残す", async () => {
  const r = await rig(async (o) => {
    o.onLine?.("{}");
    return okResult({ lastType: "report", status: "success", content: "できた" });
  });
  try {
    let settled = 0;
    await createWorkerJob(r.deps, r.input, "launch", () => settled++).start();
    assert.equal(r.runs.length, 1);
    const o = r.runs[0] as ClaudeRunOptions;
    assert.equal(o.mode, "new");
    assert.equal(o.sessionId, r.input.sessionId);
    assert.equal(o.model, "sonnet");
    assert.equal(o.prompt, "やること");
    assert.equal(o.cwd, r.input.dir);
    assert.equal(o.jsonSchema, WORKER_SCHEMA_JSON);
    assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash"], "report 道具は無い。bash だけ");
    assert.equal(o.env?.TMPDIR, join(r.input.dir, "tmp"));
    assert.ok((await lstat(join(r.input.dir, "tmp"))).isDirectory());
    // mcp 設定は bash（header で worker を判定）だけ
    const mcp = JSON.parse(await readFile(o.mcpConfigFile as string, "utf8")) as { mcpServers: Record<string, { headers: Record<string, string> }> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou"]);
    assert.deepEqual(mcp.mcpServers.bantou?.headers, { "x-bantou-worker-id": "w-test1" });
    assert.equal(await readFile(o.appendSystemPromptFile as string, "utf8"), WORKER_GUIDE + "\n");
    // 返し先・中身
    assert.deepEqual(r.sent, [{ to: "cap-main", body: { status: "success", content: "できた" } }]);
    // tracker は session ごとに付き、出力で touch され、終わりで閉じる
    assert.equal(r.trackers.length, 1);
    assert.deepEqual({ parentId: r.trackers[0]?.opts.parentId, ws: r.trackers[0]?.opts.ws }, { parentId: "cap-main", ws: "ws://127.0.0.1:1/center" });
    assert.equal(r.trackers[0]?.touched, 1);
    assert.equal(r.trackers[0]?.closed, true);
    assert.equal(settled, 1);
    const st = await readState(r.input.dir);
    assert.equal(st?.parent_id, "cap-main");
    assert.equal(st?.ws, "ws://127.0.0.1:1/center");
    assert.equal(st?.model, "sonnet");
    assert.equal(st?.session_id, "22222222-2222-4222-8222-222222222222");
    assert.ok(st?.last_finished_at);
  } finally {
    await r.cleanup();
  }
});

const SCHEMA = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas", headers: { Authorization: "Bearer SECRETTOKEN" } };

test("worker: launch の schema と config の openspecUrl が両方在れば、openspec（x-schema-discovery = schema の JSON 文字列）と mcp__openspec__* を足す。state.json には schema を生のまま残す", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.openspecUrl = "http://127.0.0.1:9000/mcp";
    const logs: string[] = [];
    r.deps.log = (m) => void logs.push(m);
    await createWorkerJob(r.deps, { ...r.input, schema: SCHEMA }, "launch").start();
    const o = r.runs[0] as ClaudeRunOptions;
    const mcp = JSON.parse(await readFile(o.mcpConfigFile as string, "utf8")) as { mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou", "openspec"]);
    assert.equal(mcp.mcpServers.openspec?.type, "http");
    assert.equal(mcp.mcpServers.openspec?.url, "http://127.0.0.1:9000/mcp");
    assert.deepEqual(mcp.mcpServers.openspec?.headers, { "x-schema-discovery": JSON.stringify(SCHEMA) });
    assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash", "mcp__openspec__*"]);
    assert.deepEqual((await readState(r.input.dir))?.schema, SCHEMA);
    assert.ok(!logs.join("\n").includes("SECRETTOKEN"), "schema の認証の値は log に出ない");
  } finally {
    await r.cleanup();
  }
});

test("worker: openspecUrl が無い、または launch に schema が無ければ openspec を足さない", async () => {
  for (const [openspecUrl, schema] of [[undefined, SCHEMA], ["http://127.0.0.1:9000/mcp", undefined]] as const) {
    const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
    try {
      if (openspecUrl !== undefined) r.deps.config.openspecUrl = openspecUrl;
      await createWorkerJob(r.deps, { ...r.input, ...(schema !== undefined ? { schema } : {}) }, "launch").start();
      const o = r.runs[0] as ClaudeRunOptions;
      const mcp = JSON.parse(await readFile(o.mcpConfigFile as string, "utf8")) as { mcpServers: Record<string, unknown> };
      assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou"]);
      assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash"]);
    } finally {
      await r.cleanup();
    }
  }
});

test("worker: reply の起こし直し（resumeInput）も state.json の schema で openspec を足す", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.openspecUrl = "http://127.0.0.1:9000/mcp";
    await createWorkerJob(r.deps, { ...r.input, schema: SCHEMA }, "launch").start();
    const again = await resumeInput(r.input.dir, "続き");
    assert.deepEqual(again?.schema, SCHEMA);
    await createWorkerJob(r.deps, again as WorkerRunInput, "reply").start();
    const o = r.runs[1] as ClaudeRunOptions;
    const mcp = JSON.parse(await readFile(o.mcpConfigFile as string, "utf8")) as { mcpServers: Record<string, unknown> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou", "openspec"]);
  } finally {
    await r.cleanup();
  }
});

test("worker: message（ask）は session-id（最後の result の）付きで返る", async () => {
  const r = await rig(async () => okResult({ lastType: "message", status: "ask", content: "どちら？" }, "33333333-3333-4333-8333-333333333333"));
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.deepEqual(r.sent, [{ to: "cap-main", body: { "session-id": "33333333-3333-4333-8333-333333333333", status: "ask", content: "どちら？" } }]);
  } finally {
    await r.cleanup();
  }
});

test("worker: process が落ちて最後の出力が無ければ failed を付けて返す", async () => {
  const r = await rig(async () => ({ ok: false, sessionMissing: false, timedOut: false, detail: "終了コード 1", durationMs: 1 }));
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]?.body.status, "failed");
    assert.ok(!("session-id" in (r.sent[0]?.body ?? {})));
  } finally {
    await r.cleanup();
  }
});

test("worker: 準備で失敗（mcp 未起動）しても failed を返し、queue の枠を返す", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.mcpUrl = () => undefined;
    let settled = 0;
    await createWorkerJob(r.deps, r.input, "launch", () => settled++).start();
    assert.equal(r.runs.length, 0);
    assert.equal(r.sent[0]?.body.status, "failed");
    assert.equal(r.trackers[0]?.closed, true);
    assert.equal(settled, 1);
  } finally {
    await r.cleanup();
  }
});

test("worker: cap への返信が失敗しても落ちない", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.sendToCap = async () => {
      throw new Error("Name is ambiguous");
    };
    await createWorkerJob(r.deps, r.input, "launch").start();
  } finally {
    await r.cleanup();
  }
});

test("worker: stop（abort）で止めた worker の結果は cap へ送らない。起こす前に止めれば起こさない", async () => {
  let release!: () => void;
  const gate = new Promise<void>((res) => (release = res));
  const r = await rig(async () => {
    await gate;
    return okResult({ lastType: "report", status: "success", content: "x" });
  });
  try {
    const job = createWorkerJob(r.deps, r.input, "launch");
    const p = job.start();
    await new Promise((res) => setTimeout(res, 20));
    job.abort();
    release();
    await p;
    assert.deepEqual(r.sent, []);
    assert.equal(r.trackers[0]?.closed, true);

    const r2 = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
    try {
      const j2 = createWorkerJob(r2.deps, r2.input, "launch");
      j2.abort();
      await j2.start();
      assert.equal(r2.runs.length, 0);
      assert.deepEqual(r2.sent, []);
    } finally {
      await r2.cleanup();
    }
  } finally {
    await r.cleanup();
  }
});

test("worker: reply の起こし直しは state.json の session / cap / ws / model で --resume し、同じ cwd で動く", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "1 回目" }));
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    const again = await resumeInput(r.input.dir, "A案で");
    assert.ok(again);
    assert.equal(again.mode, "resume");
    assert.equal(again.sessionId, "22222222-2222-4222-8222-222222222222");
    assert.equal(again.parentId, "cap-main");
    assert.equal(again.ws, "ws://127.0.0.1:1/center");
    assert.equal(again.model, "sonnet");
    assert.equal(again.dir, r.input.dir);
    assert.equal(again.prompt, "A案で");
    await createWorkerJob(r.deps, again, "reply").start();
    const o = r.runs[1] as ClaudeRunOptions;
    assert.equal(o.mode, "resume");
    assert.equal(o.sessionId, "22222222-2222-4222-8222-222222222222");
    assert.equal(o.cwd, r.input.dir);
    assert.equal(o.prompt, "A案で");
    assert.equal(r.sent.length, 2);
    assert.equal(await resumeInput(join(r.ws, "workers", "none"), "x"), undefined);
  } finally {
    await r.cleanup();
  }
});

// -- protocol 2.1.0: center の居場所（候補）を tracker に渡す ---------------------------------

const CENTER_A = { hosts: ["192.168.1.200", "fd00::5"], port: 7910, token: "derived a" };
const CENTER_B = { hosts: ["10.0.0.5"], port: 7910, token: "derived a" };

test("worker 2.1.0: tracker の候補は、繋ぐたびに「覚えている最新の center → launch の時の center → 無ければ空（ws 1 個）」。state.json に center の名前とその時の center を持つ", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const book = new Map<string, typeof CENTER_A>();
    const reached: string[] = [];
    const unreachable: string[] = [];
    r.deps.centers = { get: (n) => book.get(n), reached: (n) => void reached.push(n), unreachable: (n) => void unreachable.push(n) };
    await createWorkerJob(r.deps, { ...r.input, centerName: "center-1", center: CENTER_A }, "launch").start();
    const o = r.trackers[0]!.opts;
    assert.equal(o.ws, "ws://127.0.0.1:1/center", "ws 1 個も渡す（候補が無い時の唯一の候補）");
    // 覚えが無い間は launch の時の center（IPv6 は []、token は encode）
    assert.deepEqual(o.urls?.(), ["ws://192.168.1.200:7910/ws/worker?token=derived%20a", "ws://[fd00::5]:7910/ws/worker?token=derived%20a"]);
    // center-info で覚えが置き換わると、次に引いた時から新しい候補
    book.set("center-1", CENTER_B);
    assert.deepEqual(o.urls?.(), ["ws://10.0.0.5:7910/ws/worker?token=derived%20a"]);
    // 繋がった・全部に繋げない は、center の名前で daemon へ知らせる
    o.onOpen?.();
    o.onUnreachable?.();
    assert.deepEqual([reached, unreachable], [["center-1"], ["center-1"]]);
    const st = await readState(r.input.dir);
    assert.equal(st?.center_name, "center-1");
    assert.deepEqual(st?.center, CENTER_A);
  } finally {
    await r.cleanup();
  }
});

test("worker 2.1.0: center の無い launch（旧い center）は候補が空 = ws 1 個で今までどおり。全部に繋げなくても center へは聞き直さない", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const unreachable: string[] = [];
    r.deps.centers = { get: () => undefined, unreachable: (n) => void unreachable.push(n) };
    await createWorkerJob(r.deps, { ...r.input, centerName: "old-center" }, "launch").start();
    const o = r.trackers[0]!.opts;
    assert.deepEqual(o.urls?.(), []);
    assert.equal(o.ws, "ws://127.0.0.1:1/center");
    o.onUnreachable?.();
    assert.deepEqual(unreachable, []);
    const st = await readState(r.input.dir);
    assert.equal(st?.center_name, "old-center");
    assert.equal(st?.center, undefined);
    // centers を渡さない deps（覚え無し）でも動く
    delete r.deps.centers;
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.deepEqual(r.trackers[1]!.opts.urls?.(), []);
  } finally {
    await r.cleanup();
  }
});

test("worker 2.1.0: reply の起こし直しは state の center の名前と center を引き継ぎ、覚えている最新の候補で繋ぐ。旧い state（center の名前が無い）は reply の送り主を center の名前にする", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const book = new Map<string, typeof CENTER_A>();
    r.deps.centers = { get: (n) => book.get(n) };
    await createWorkerJob(r.deps, { ...r.input, centerName: "center-1", center: CENTER_A }, "launch").start();
    // 起こし直しの前に center の address が変わった（center-info で覚えが置き換わった）
    book.set("center-1", CENTER_B);
    const again = await resumeInput(r.input.dir, "A案で", "someone-else");
    assert.equal(again?.centerName, "center-1", "state の center の名前が勝つ");
    assert.deepEqual(again?.center, CENTER_A);
    await createWorkerJob(r.deps, again!, "reply").start();
    assert.deepEqual(r.trackers[1]!.opts.urls?.(), ["ws://10.0.0.5:7910/ws/worker?token=derived%20a"], "launch の時の宛先ではなく、最新の候補");

    // 旧い版が書いた state（ws だけ）
    const old = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
    try {
      await createWorkerJob(old.deps, old.input, "launch").start();
      const a1 = await resumeInput(old.input.dir, "x");
      assert.equal(a1?.centerName, undefined);
      assert.equal(a1?.center, undefined);
      const a2 = await resumeInput(old.input.dir, "x", "center-9");
      assert.equal(a2?.centerName, "center-9");
      old.deps.centers = { get: (n) => (n === "center-9" ? CENTER_B : undefined) };
      await createWorkerJob(old.deps, a2!, "reply").start();
      assert.deepEqual(old.trackers[1]!.opts.urls?.(), ["ws://10.0.0.5:7910/ws/worker?token=derived%20a"]);
      assert.equal(old.trackers[1]!.opts.ws, "ws://127.0.0.1:1/center");
    } finally {
      await old.cleanup();
    }
  } finally {
    await r.cleanup();
  }
});

test("worker 2.1.0: 動いている間だけ、center の覚えの置き換わり（watch）で tracker に繋ぎ直しを頼む。終わったら外す", async () => {
  let fire: (() => void) | undefined;
  let watching = 0;
  let during = -1;
  const r = await rig(async () => {
    fire?.();
    fire?.();
    during = watching;
    return okResult({ lastType: "report", status: "success", content: "x" });
  });
  try {
    r.deps.centers = {
      get: () => CENTER_A,
      watch: (name, fn) => {
        assert.equal(name, "center-1");
        fire = fn;
        watching++;
        return () => void watching--;
      },
    };
    await createWorkerJob(r.deps, { ...r.input, centerName: "center-1", center: CENTER_A }, "launch").start();
    assert.equal(during, 1);
    assert.equal(r.trackers[0]!.refreshed, 2);
    assert.equal(watching, 0, "終わったら外す");
    // center の名前が無い worker（旧い state・名前の無い送り主）は watch しない
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.equal(watching, 0);
  } finally {
    await r.cleanup();
  }
});

// 0.1.74 の center は headers の無い schema（{ type: "http", url }）を launch に付ける（protocol 2.2.0）。それでも openspec を足して起こす
test("worker: headers の無い schema（2.2.0 の center の形）でも openspec を足し、state.json に残す", async () => {
  const bare = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas" };
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.openspecUrl = "http://127.0.0.1:9000/mcp";
    await createWorkerJob(r.deps, { ...r.input, schema: bare }, "launch").start();
    const o = r.runs[0] as ClaudeRunOptions;
    const mcp = JSON.parse(await readFile(o.mcpConfigFile as string, "utf8")) as { mcpServers: Record<string, { headers: Record<string, string> }> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou", "openspec"]);
    assert.deepEqual(mcp.mcpServers.openspec?.headers, { "x-schema-discovery": JSON.stringify(bare) });
    assert.deepEqual((await readState(r.input.dir))?.schema, bare);
  } finally {
    await r.cleanup();
  }
});
