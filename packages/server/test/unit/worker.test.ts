import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ClaudeRunOptions, ClaudeRunResult } from "../../server/worker/claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE } from "../../shared/utils/defaults";
import type { Config } from "../../shared/types/config";
import { WORKER_GUIDE } from "../../server/worker/prompts";
import { WORKER_SCHEMA_JSON } from "../../shared/utils/worker-schema";
import type { CapMessage, CapReport } from "../../shared/types/report";
import { hostWithRunner, type FakeRunner } from "../helpers/fake-claude";
import { dropStateStore, stateStore } from "../../server/stores/state";
import type { WorkerState } from "../../shared/types/worker";
import type { Tracker, TrackerOptions } from "../../server/worker/tracker";
import type { InboundMessage } from "@unagents/messenger-client";
import { createDispatcher } from "../../server/messenger/dispatcher";
import { createWorkQueue } from "../../server/worker/queue";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../server/worker/worker";

interface Rig {
  ws: string;
  runs: ClaudeRunOptions[];
  sent: Array<{ to: string; body: CapMessage | CapReport }>;
  trackers: Array<{ opts: TrackerOptions; touched: number; closed: boolean; refreshed: number; waiting: boolean[] }>;
  deps: WorkerDeps;
  input: WorkerRunInput;
  cleanup(): Promise<void>;
}

/** input の worker の記録（<workspace>/<cap>/state.json から）。 */
const readState = async (input: WorkerRunInput): Promise<WorkerState | undefined> =>
  (await stateStore(dirname(dirname(input.dir))).findByWorkerId(input.workerId))?.state;

/** input の worker の記録から reply の起こし直しの入力を作る（daemon と同じく記録を引いてから resumeInput）。 */
const resumeOf = async (input: WorkerRunInput, prompt: string, sender?: string): Promise<WorkerRunInput | undefined> => {
  const hit = await stateStore(dirname(dirname(input.dir))).findByWorkerId(input.workerId);
  return hit !== undefined ? resumeInput(hit, prompt, sender) : undefined;
};

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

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
  const runner: FakeRunner = {
    run: (o) => {
      runs.push(o);
      return run(o);
    },
  };
  const host = hostWithRunner(runner, config);
  await host.start();
  const sent: Rig["sent"] = [];
  const trackers: Rig["trackers"] = [];
  const deps: WorkerDeps = {
    config,
    agents: host,
    mcpUrl: () => "http://127.0.0.1:7902/mcp",
    sendToCap: async (to, body) => {
      sent.push({ to, body });
    },
    makeTracker: (opts): Tracker => {
      const t = { opts, touched: 0, closed: false, refreshed: 0, waiting: [] as boolean[] };
      trackers.push(t);
      return { touch: () => void t.touched++, refresh: () => void t.refreshed++, setWaiting: (on: boolean) => void t.waiting.push(on), close: () => void (t.closed = true) };
    },
    log: () => {},
  };
  const input: WorkerRunInput = {
    workerId: "w-test1",
    dir: join(ws, "cap-main", "w-test1"),
    parentId: "cap-main",
    ws: "ws://127.0.0.1:1/center",
    model: "sonnet",
    mode: "new",
    sessionId: "11111111-1111-4111-8111-111111111111",
    prompt: "やること",
  };
  return { ws, runs, sent, trackers, deps, input, cleanup: async () => {
    host.stop();
    dropStateStore(ws);
    await rm(ws, { recursive: true, force: true });
  } };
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
    assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash", "mcp__bantou__prepare_workspace"], "report 道具は無い。bash と prepare_workspace だけ");
    // 作業の環境は prepare_workspace 経由でだけ用意する（git clone は Bash の command の形で禁止する）。config の disallowedTools はそのまま
    assert.deepEqual(o.extraDisallowedTools, ["Bash(git clone:*)"]);
    // TMPDIR は server が渡さない（server の env の物がそのまま通るだけ）。tmp/ も作らない
    assert.equal(o.env?.TMPDIR, process.env.TMPDIR);
    assert.equal(await exists(join(r.input.dir, "tmp")), false);
    // claude の出力は cap の jsonl/ に worker の id を名前に入れて置く
    assert.equal(o.logFile, join(r.ws, "cap-main", "jsonl", "w-test1.jsonl"));
    // mcp 設定は bash（header で worker を判定）だけ
    const mcp = JSON.parse(o.mcpConfig as string) as { mcpServers: Record<string, { headers: Record<string, string> }> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou"]);
    assert.deepEqual(mcp.mcpServers.bantou?.headers, { "x-bantou-worker-id": "w-test1" });
    // 指示文は file でなく文のまま渡す
    assert.equal(o.appendSystemPrompt, WORKER_GUIDE);
    // 返し先・中身
    assert.deepEqual(r.sent, [{ to: "cap-main", body: { status: "success", content: "できた" } }]);
    // tracker は session ごとに付き、出力で touch され、終わりで閉じる
    assert.equal(r.trackers.length, 1);
    assert.deepEqual({ parentId: r.trackers[0]?.opts.parentId, ws: r.trackers[0]?.opts.ws }, { parentId: "cap-main", ws: "ws://127.0.0.1:1/center" });
    assert.equal(r.trackers[0]?.touched, 1);
    assert.equal(r.trackers[0]?.closed, true);
    assert.equal(settled, 1);
    const st = await readState(r.input);
    assert.equal(st?.parent_id, "cap-main");
    assert.equal(st?.ws, "ws://127.0.0.1:1/center");
    assert.equal(st?.model, "sonnet");
    assert.equal(st?.session_id, "22222222-2222-4222-8222-222222222222");
    assert.ok(st?.last_finished_at);
    // 記録は cap の state.json（0600）。worker の dir には置かない
    assert.equal((await stat(join(r.ws, "cap-main", "state.json"))).mode & 0o777, 0o600);
    assert.equal(await exists(join(r.input.dir, "state.json")), false);
    // server は worker の dir に何も置かない（logs/mcp.json・logs/system-prompt.md を作らない）
    assert.deepEqual(await readdir(r.input.dir), []);
  } finally {
    await r.cleanup();
  }
});

test("worker: config の extraMcp（worker 向けの stdio）は bantou と同じ --mcp-config の JSON に入り、mcp__<name> を許可に足す。cap 向けだけの物は入らない", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.extraMcp = {
      fetch: { command: "npx", args: ["-y", "some-mcp"], env: { API_KEY: "v1" }, targets: ["worker"] },
      caponly: { command: "x", args: [], env: {}, targets: ["cap"] },
    };
    await createWorkerJob(r.deps, r.input, "launch").start();
    const o = r.runs[0] as ClaudeRunOptions;
    const mcp = JSON.parse(o.mcpConfig as string) as { mcpServers: Record<string, unknown> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou", "fetch"]);
    assert.deepEqual(mcp.mcpServers.fetch, { type: "stdio", command: "npx", args: ["-y", "some-mcp"], env: { API_KEY: "v1" } });
    assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash", "mcp__bantou__prepare_workspace", "mcp__fetch"]);
    assert.deepEqual(await readdir(r.input.dir), []);
  } finally {
    await r.cleanup();
  }
});

test("worker: reply の起こし直し（resume）も同じ形（--mcp-config の JSON の文字列と指示文）で渡し、worker の dir に何も作らない", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.extraMcp = { fetch: { command: "npx", args: [], env: {}, targets: ["worker"] } };
    await createWorkerJob(r.deps, r.input, "launch").start();
    const again = await resumeOf(r.input, "続き");
    await createWorkerJob(r.deps, again as WorkerRunInput, "reply").start();
    const [first, second] = r.runs as [ClaudeRunOptions, ClaudeRunOptions];
    assert.equal(second.mode, "resume");
    assert.equal(second.cwd, r.input.dir);
    assert.equal(second.mcpConfig, first.mcpConfig);
    assert.deepEqual(Object.keys((JSON.parse(second.mcpConfig as string) as { mcpServers: Record<string, unknown> }).mcpServers), ["bantou", "fetch"]);
    assert.equal(second.appendSystemPrompt, WORKER_GUIDE);
    assert.deepEqual(second.extraAllowedTools, first.extraAllowedTools);
    assert.deepEqual(await readdir(r.input.dir), []);
    assert.equal(await exists(join(r.input.dir, "logs")), false);
  } finally {
    await r.cleanup();
  }
});

const SCHEMA = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas", headers: { Authorization: "Bearer SECRETTOKEN" } };

test("worker: launch の schema と config の openspecUrl が両方在れば、openspec（接続 URL の query schemaSource = schema の url。x-schema-discovery の header は付けない）と mcp__openspec__* を足す。state.json には schema を生のまま残す", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.openspecUrl = "http://127.0.0.1:9000/mcp";
    const logs: string[] = [];
    r.deps.log = (m) => void logs.push(m);
    await createWorkerJob(r.deps, { ...r.input, schema: SCHEMA }, "launch").start();
    const o = r.runs[0] as ClaudeRunOptions;
    const mcp = JSON.parse(o.mcpConfig as string) as { mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }> };
    assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou", "openspec"]);
    assert.equal(mcp.mcpServers.openspec?.type, "http");
    assert.equal(mcp.mcpServers.openspec?.url, `http://127.0.0.1:9000/mcp?schemaSource=${encodeURIComponent(SCHEMA.url)}`);
    assert.equal("headers" in mcp.mcpServers.openspec!, false);
    assert.ok(!o.mcpConfig!.includes("x-schema-discovery"));
    assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash", "mcp__bantou__prepare_workspace", "mcp__openspec__*"]);
    assert.deepEqual((await readState(r.input))?.schema, SCHEMA);
    assert.ok(!logs.join("\n").includes("SECRETTOKEN"), "schema の認証の値は log に出ない");
  } finally {
    await r.cleanup();
  }
});

test("worker（protocol 2.2.0）: headers の無い schema も受け、schemaSource には schema の url を入れる（state.json・reply の起こし直しでも同じ）", async () => {
  const noAuth = { type: "http" as const, url: "http://10.0.0.5:7910/mcp/schemas" };
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    r.deps.config.openspecUrl = "http://127.0.0.1:9000/mcp";
    await createWorkerJob(r.deps, { ...r.input, schema: noAuth }, "launch").start();
    const read = async (i: number) => (JSON.parse((r.runs[i] as ClaudeRunOptions).mcpConfig as string) as { mcpServers: Record<string, { url: string }> }).mcpServers;
    const first = await read(0);
    const want = `http://127.0.0.1:9000/mcp?schemaSource=${encodeURIComponent(noAuth.url)}`;
    assert.equal(first.openspec?.url, want);
    assert.deepEqual((await readState(r.input))?.schema, noAuth);
    const again = await resumeOf(r.input, "続き");
    assert.deepEqual(again?.schema, noAuth);
    await createWorkerJob(r.deps, again as WorkerRunInput, "reply").start();
    assert.equal((await read(1)).openspec?.url, want);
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
      const mcp = JSON.parse(o.mcpConfig as string) as { mcpServers: Record<string, unknown> };
      assert.deepEqual(Object.keys(mcp.mcpServers), ["bantou"]);
      assert.deepEqual(o.extraAllowedTools, ["mcp__bantou__bash", "mcp__bantou__prepare_workspace"]);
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
    const again = await resumeOf(r.input, "続き");
    assert.deepEqual(again?.schema, SCHEMA);
    await createWorkerJob(r.deps, again as WorkerRunInput, "reply").start();
    const o = r.runs[1] as ClaudeRunOptions;
    const mcp = JSON.parse(o.mcpConfig as string) as { mcpServers: Record<string, unknown> };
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

test("worker: launch の parent-id が名前の形に合うが長すぎる（path の 1 要素の上限を超える）時、worker の dir の mkdir の失敗を cap へ failed で返す（dispatcher → queue → job を通す）", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const logs: string[] = [];
    r.deps.log = (m) => void logs.push(m);
    const parentId = "c".repeat(300);
    let settle!: () => void;
    const settled = new Promise<void>((res) => (settle = res));
    const queue = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => 0 });
    const d = createDispatcher({
      workspace: r.ws,
      serverVersion: "0.0.0",
      queue,
      makeJob: (input, kind) => createWorkerJob(r.deps, input, kind, settle),
      replyToSender: async () => {},
      log: (m) => void logs.push(m),
    });
    await d.handle({
      text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": parentId, prompt: "やる", ws: "ws://c/ws" }),
      meta: { protocol: "bantou", version: "2.0.0" },
      from_id: "id-center",
      from_name: "center-name",
      mode: "message" as InboundMessage["mode"],
    });
    await settled;
    queue.close();
    assert.equal(r.runs.length, 0);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.to, parentId);
    const body = r.sent[0]!.body;
    assert.equal(body.status, "failed");
    assert.ok(!("session-id" in body));
    assert.match(body.content, /^server が worker を起こせなかった: ENAMETOOLONG/);
    assert.ok(logs.some((l) => l.startsWith("worker の実行に失敗: ")));
    assert.ok(logs.some((l) => l.startsWith(`cap へ返信: to=${parentId} `) && l.endsWith("report status=failed")));
    assert.equal(r.trackers[0]?.closed, true);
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
    const again = await resumeOf(r.input, "A案で");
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
    // 起こし直しでも同じ jsonl の file（claude.ts が追記で開く）
    assert.equal(o.logFile, (r.runs[0] as ClaudeRunOptions).logFile);
    assert.equal(o.logFile, join(r.ws, "cap-main", "jsonl", "w-test1.jsonl"));
    assert.equal(await resumeOf({ ...r.input, workerId: "w-none" }, "x"), undefined);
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
    const st = await readState(r.input);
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
    const st = await readState(r.input);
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
    const again = await resumeOf(r.input, "A案で", "someone-else");
    assert.equal(again?.centerName, "center-1", "state の center の名前が勝つ");
    assert.deepEqual(again?.center, CENTER_A);
    await createWorkerJob(r.deps, again!, "reply").start();
    assert.deepEqual(r.trackers[1]!.opts.urls?.(), ["ws://10.0.0.5:7910/ws/worker?token=derived%20a"], "launch の時の宛先ではなく、最新の候補");

    // 旧い版が書いた state（ws だけ）
    const old = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
    try {
      await createWorkerJob(old.deps, old.input, "launch").start();
      const a1 = await resumeOf(old.input, "x");
      assert.equal(a1?.centerName, undefined);
      assert.equal(a1?.center, undefined);
      const a2 = await resumeOf(old.input, "x", "center-9");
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

test("worker: server の env に TMPDIR が無ければ、claude の env にも TMPDIR は無い（server は TMPDIR を足さない）", async () => {
  const saved = process.env.TMPDIR;
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    delete process.env.TMPDIR;
    await createWorkerJob(r.deps, r.input, "launch").start();
    const o = r.runs[0] as ClaudeRunOptions;
    assert.equal(Object.hasOwn(o.env ?? {}, "TMPDIR"), false);
    assert.equal(await exists(join(r.input.dir, "tmp")), false);
  } finally {
    if (saved !== undefined) process.env.TMPDIR = saved;
    await r.cleanup();
  }
});

test("worker: 同じ cap の worker を並行に起こしても、cap の state.json に全部の記録が残る", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const inputs = ["w-p1", "w-p2", "w-p3", "w-p4", "w-p5"].map((id, i) => ({
      ...r.input,
      workerId: id,
      dir: join(r.ws, "cap-main", id),
      sessionId: `00000000-0000-4000-8000-00000000000${i}`,
    }));
    await Promise.all(inputs.map((i) => createWorkerJob(r.deps, i, "launch").start()));
    dropStateStore(r.ws);
    const f = JSON.parse(await readFile(join(r.ws, "cap-main", "state.json"), "utf8")) as { workers: WorkerState[] };
    assert.deepEqual(f.workers.map((w) => w.worker_id).sort(), inputs.map((i) => i.workerId));
    assert.ok(f.workers.every((w) => w.last_finished_at !== null));
  } finally {
    await r.cleanup();
  }
});

test("worker（protocol 2.3.0）: launch の workerArgs を claude に渡し、state.json に持ち、reply の起こし直しでも同じ workerArgs を付ける", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "1 回目" }), { extraArgs: ["--x"] });
  try {
    const workerArgs = ["--settings", "{\"a\":1}", "--add-dir", "/a b"];
    await createWorkerJob(r.deps, { ...r.input, workerArgs }, "launch").start();
    const first = r.runs[0] as ClaudeRunOptions;
    assert.deepEqual(first.extraArgs, ["--x"]);
    assert.deepEqual(first.workerArgs, workerArgs);
    assert.deepEqual((await readState(r.input))?.worker_args, workerArgs);
    const again = await resumeOf(r.input, "A案で");
    assert.ok(again);
    assert.deepEqual(again.workerArgs, workerArgs);
    await createWorkerJob(r.deps, again, "reply").start();
    const second = r.runs[1] as ClaudeRunOptions;
    assert.equal(second.mode, "resume");
    assert.deepEqual(second.workerArgs, workerArgs);
    assert.deepEqual(second.extraArgs, ["--x"]);
  } finally {
    await r.cleanup();
  }
});

test("worker（protocol 2.3.0）: workerArgs の無い launch（旧い center）は今までどおり。claude に workerArgs を渡さず、state.json にも起こし直しにも無い", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "1 回目" }));
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.equal((r.runs[0] as ClaudeRunOptions).workerArgs, undefined);
    const st = await readState(r.input);
    assert.ok(st);
    assert.equal("worker_args" in st, false);
    const again = await resumeOf(r.input, "続き");
    assert.ok(again);
    assert.equal("workerArgs" in again, false);
    await createWorkerJob(r.deps, again, "reply").start();
    assert.equal((r.runs[1] as ClaudeRunOptions).workerArgs, undefined);
  } finally {
    await r.cleanup();
  }
});

test("worker: queue で待つ launch は入った時点で tracker（ws）を開いて待ち中の書き込みにし、起きたら同じ 1 本を引き継ぐ", async () => {
  const r = await rig(async (o) => {
    o.onLine?.("{}");
    return okResult({ lastType: "report", status: "success", content: "できた" });
  }, { maxParallel: 1 });
  try {
    let load = 99;
    const q = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => load, pollMs: 20 });
    const job = createWorkerJob(r.deps, r.input, "launch");
    q.submit(job);
    assert.equal(r.runs.length, 0, "負荷で待っている");
    assert.equal(r.trackers.length, 1, "待っている間に ws を開く");
    assert.deepEqual(r.trackers[0]?.waiting, [true]);
    load = 0;
    for (let i = 0; i < 100 && r.sent.length === 0; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(r.runs.length, 1);
    assert.equal(r.trackers.length, 1, "起きても ws は 1 本");
    assert.deepEqual(r.trackers[0]?.waiting, [true, false]);
    assert.equal(r.trackers[0]?.closed, true);
    q.close();
  } finally {
    await r.cleanup();
  }
});

test("worker: queue で待っている launch を stop で外すと tracker（ws）を閉じる", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const q = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => 99, pollMs: 1000 });
    let settled = 0;
    q.submit(createWorkerJob(r.deps, r.input, "launch", () => settled++));
    assert.equal(r.trackers[0]?.closed, false);
    assert.deepEqual(q.stop("cap-main"), { running: 0, queued: 1 });
    assert.equal(r.trackers[0]?.closed, true);
    assert.equal(settled, 1);
    assert.equal(r.runs.length, 0);
    q.close();
  } finally {
    await r.cleanup();
  }
});

test("worker: 動いている間は running の記録を持ち（pid も）、終わったら消す", async () => {
  const r = await rig(async (o) => {
    o.onSpawn?.({ pid: 4242 } as never);
    return okResult({ lastType: "report", status: "success", content: "x" });
  });
  try {
    const ops: string[] = [];
    r.deps.running = {
      add: (x) => void ops.push(`add ${x.parent_id} ${x.worker_id}`),
      setPid: (w, pid) => void ops.push(`pid ${w} ${pid}`),
      remove: (w) => void ops.push(`remove ${w}`),
    };
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.deepEqual(ops, ["add cap-main w-test1", "pid w-test1 4242", "remove w-test1"]);
  } finally {
    await r.cleanup();
  }
});

test("worker: start は await の前に同期で running の記録を足す（起こし始めの隙間で落ちても記録が在る）", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const ops: string[] = [];
    r.deps.running = {
      add: (x) => void ops.push(`add ${x.worker_id}`),
      setPid: () => {},
      remove: (w) => void ops.push(`remove ${w}`),
    };
    const p = createWorkerJob(r.deps, r.input, "launch").start();
    assert.deepEqual(ops, ["add w-test1"], "start を呼んだ直後（await の前）に足してある");
    await p;
    assert.deepEqual(ops, ["add w-test1", "remove w-test1"]);
  } finally {
    await r.cleanup();
  }
});

test("worker: reply の起こし直しも、queue で待つ間は tracker（ws）を開いて待ち中の書き込みにする", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const q = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => 99, pollMs: 1000 });
    q.submit(createWorkerJob(r.deps, { ...r.input, mode: "resume" }, "reply"));
    assert.equal(r.runs.length, 0);
    assert.equal(r.trackers.length, 1, "reply でも待っている間に ws を開く");
    assert.deepEqual(r.trackers[0]?.waiting, [true]);
    q.close();
  } finally {
    await r.cleanup();
  }
});

test("worker: 待ちの job の release（server の stop）は tracker（ws）を閉じる。待ちに入った時刻を持つ", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const q = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => 99, pollMs: 1000 });
    const job = createWorkerJob(r.deps, r.input, "launch");
    assert.ok(job.queuedAt !== undefined && !Number.isNaN(Date.parse(job.queuedAt)));
    q.submit(job);
    q.close();
    assert.equal(r.trackers[0]?.closed, false);
    for (const j of q.waiting()) j.release?.();
    assert.equal(r.trackers[0]?.closed, true);
  } finally {
    await r.cleanup();
  }
});

test("worker: start の tracker の用意（ensureTracker）で例外が出ても、running の記録を消し、cap へ failed を返す", async () => {
  const r = await rig(async () => okResult({ lastType: "report", status: "success", content: "x" }));
  try {
    const ops: string[] = [];
    r.deps.running = {
      add: (x) => void ops.push(`add ${x.worker_id}`),
      setPid: () => {},
      remove: (w) => void ops.push(`remove ${w}`),
    };
    r.deps.makeTracker = () => {
      throw new Error("tracker を作れない（テスト）");
    };
    let settled = 0;
    await createWorkerJob(r.deps, r.input, "launch", () => void settled++).start();
    assert.deepEqual(ops, ["add w-test1", "remove w-test1"], "例外でも finally で記録が消える");
    assert.equal(settled, 1);
    assert.equal(r.runs.length, 0);
    assert.equal(r.sent.length, 1);
    assert.equal((r.sent[0]?.body as { status: string }).status, "failed");
  } finally {
    await r.cleanup();
  }
});
