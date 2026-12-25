// #85: version 2 の launch は、選ばれた版 / rev が今の採用版 / rev と同じ時だけ起こす。記録と待ちの file は version 2 の selection と requestId をそのまま持つ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { parseAgentSelection, readLaunchRefusal, type AgentSelection } from "@agent-hand/bantou-protocol";
import type { InboundMessage } from "@unagents/messenger-client";
import { createRegistry, type AgentPlugin, type ProbeResult } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost, PROBE_INTERVAL_MS } from "../../../../server/utils/bantou/agents";
import { withFakeClaude } from "../../../helpers/fake-claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { takePending, writePending } from "../../../../server/utils/bantou/pending";
import { workerDir } from "../../../../server/utils/bantou/paths";
import type { Job } from "../../../../server/utils/bantou/queue";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { dropStateStore, parseWorkerState, stateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";
import { createDispatcher } from "../../../../server/utils/bantou/daemon";
import { createWorkQueue } from "../../../../server/utils/bantou/queue";

const v2 = (pluginVersion: string, catalogRevision: number): AgentSelection =>
  ({ version: 2, pluginId: "codex", modelId: "m1", agentOptions: {}, pluginVersion, catalogRevision }) as unknown as AgentSelection;

const FAKE = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const OK_TEXT = JSON.stringify({ lastType: "message", status: "ask", content: "どちらにしますか" });

type Adopted = WorkerDeps["adopted"];

async function rig(adopted: Adopted | null, allowed: string[] = ["claude", "codex"]) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-v2-rev-test-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: { FAKE_MODE: "ok", FAKE_TEXT: OK_TEXT } },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed },
  };
  const registry = createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } });
  const host = createAgentHost({ config, log: () => {}, registry: withFakeClaude(registry, { run: async () => ({ ok: false, detail: "fake", timedOut: false, signal: null, sessionMissing: false, durationMs: 1 }) as never }, config) });
  await host.start();
  const sent: Array<CapMessage | CapReport> = [];
  const logs: string[] = [];
  const asked: string[] = [];
  const deps: WorkerDeps = {
    config,
    agents: host,
    ...(adopted !== null && adopted !== undefined ? { adopted: (id: string) => { asked.push(id); return adopted(id); } } : {}),
    mcpUrl: () => "http://127.0.0.1:1/mcp",
    sendToCap: async (_to, b) => { sent.push(b); },
    makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: (m) => { logs.push(m); },
  };
  const input = (over: Partial<WorkerRunInput> = {}): WorkerRunInput => ({
    workerId: "w-v2a", dir: join(ws, "cap-main", "w-v2a"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c",
    mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go", ...over,
  });
  const run = async (i: WorkerRunInput, kind: "launch" | "reply" = "launch") => {
    await new Promise<void>((r) => void createWorkerJob(deps, i, kind, r).start());
  };
  return { ws, sent, logs, asked, input, run, deps, host, done: async () => { host.stop(); dropStateStore(ws); await rm(ws, { recursive: true, force: true }); } };
}

test("version 2 の selection は protocol の検査を通る（この試験の前提）", () => {
  assert.equal(parseAgentSelection(v2("1.2.3", 7)).ok, true);
});

test("version 2 の launch: 版 / rev が採用版と同じなら起こし、記録は version 2 の selection と requestId をそのまま持つ。reply は同じ版 / rev で起こし直す", async () => {
  const r = await rig(() => ({ pluginVersion: "1.2.3", catalogRevision: 7 }));
  try {
    const i = r.input({ agentSelection: v2("1.2.3", 7), requestId: "req-v2" });
    await r.run(i);
    assert.equal(r.sent.length, 1);
    assert.equal((r.sent[0] as { status?: string }).status, "ask");
    assert.deepEqual(r.asked, ["codex"]);
    // server の再起動を真似て記録を読み直す
    dropStateStore(r.ws);
    const hit = (await stateStore(r.ws).findByWorkerId("w-v2a"))!;
    assert.deepEqual(hit.state.agent_selection, v2("1.2.3", 7));
    assert.equal(hit.state.request_id, "req-v2");
    const ri = resumeInput(hit, "答え");
    assert.deepEqual(ri.agentSelection, v2("1.2.3", 7));
    assert.equal(ri.requestId, "req-v2");
  } finally { await r.done(); }
});

test("version 2 の launch: 版が違う・rev が違う・採用版が無い時は、起こさずに failed（revision-unmatched）をちょうど 1 回", async () => {
  const cases: Array<[string, Adopted, AgentSelection]> = [
    ["版が違う", () => ({ pluginVersion: "1.2.4", catalogRevision: 7 }), v2("1.2.3", 7)],
    ["rev が違う", () => ({ pluginVersion: "1.2.3", catalogRevision: 8 }), v2("1.2.3", 7)],
    ["採用版が無い", () => undefined, v2("1.2.3", 7)],
  ];
  for (const [name, adopted, sel] of cases) {
    const r = await rig(adopted);
    try {
      await r.run(r.input({ agentSelection: sel, requestId: "req-x" }));
      assert.equal(r.sent.length, 1, name);
      const b = r.sent[0] as { status?: string; content?: string };
      assert.equal(b.status, "failed", name);
      assert.match(b.content ?? "", /revision-unmatched/, name);
      // 2.6.1: requestId の在る断りは、request-id と refusal-reason を一緒に載せる
      assert.equal((b as Record<string, unknown>)["request-id"], "req-x", name);
      assert.equal((b as Record<string, unknown>)["refusal-reason"], "revision-unmatched", name);
      assert.equal(await stateStore(r.ws).findByWorkerId("w-v2a"), undefined, `${name}: 記録を作らない`);
      assert.ok(r.logs.some((m) => m.includes("版 / rev が合わない launch を断る")), name);
    } finally { await r.done(); }
  }
});

test("version 2 の launch: requestId の無い断りは、request-id も refusal-reason も載せない", async () => {
  const r = await rig(() => undefined);
  try {
    await r.run(r.input({ agentSelection: v2("1.2.3", 7) }));
    assert.equal(r.sent.length, 1);
    const b = r.sent[0] as unknown as Record<string, unknown>;
    assert.equal(b.status, "failed");
    assert.match(String(b.content ?? ""), /revision-unmatched/);
    assert.equal("request-id" in b, false);
    assert.equal("refusal-reason" in b, false);
  } finally { await r.done(); }
});

test("version 2 の launch: unavailable-plugin の断りは request-id を常に載せ、refusal-reason は意味が確定する code の時だけ載せる", async () => {
  const ok = () => ({ pluginVersion: "1.2.3", catalogRevision: 7 });
  const cases: Array<[string, string[] | undefined, AgentSelection, string | undefined]> = [
    ["知らない plugin", undefined, { ...v2("1.2.3", 7), pluginId: "nope" } as unknown as AgentSelection, "unsupported"],
    // not_allowed は明示の無効化か許可の範囲外かを区別できないので、refusal-reason を載せない（request-id と content だけ）
    ["許可していない plugin", ["claude"], v2("1.2.3", 7), undefined],
    ["catalog に無い model（退役かは判別できない）", undefined, { ...v2("1.2.3", 7), modelId: "zzz" } as unknown as AgentSelection, undefined],
  ];
  for (const [name, allowed, sel, reason] of cases) {
    const r = await rig(ok, allowed);
    try {
      await r.run(r.input({ agentSelection: sel, requestId: "req-u" }));
      assert.equal(r.sent.length, 1, name);
      const b = r.sent[0] as unknown as Record<string, unknown>;
      assert.equal(b.status, "failed", name);
      assert.match(String(b.content ?? ""), /unavailable-plugin/, name);
      assert.equal(b["request-id"], "req-u", name);
      if (reason === undefined) assert.equal("refusal-reason" in b, false, name);
      else assert.equal(b["refusal-reason"], reason, name);
      assert.equal(await stateStore(r.ws).findByWorkerId("w-v2a"), undefined, `${name}: 記録を作らない`);
    } finally { await r.done(); }
  }
});

test("unavailable-plugin の断り: version 1 と requestId の無い version 2 には、request-id も refusal-reason も載せない", async () => {
  const sels: Array<[string, AgentSelection, string | undefined]> = [
    ["version 1", { version: 1, pluginId: "nope", modelId: "m1", agentOptions: {} } as unknown as AgentSelection, "req-v1"],
    ["version 2・requestId 無し", { ...v2("1.2.3", 7), pluginId: "nope" } as unknown as AgentSelection, undefined],
  ];
  for (const [name, sel, requestId] of sels) {
    const r = await rig(() => ({ pluginVersion: "1.2.3", catalogRevision: 7 }));
    try {
      await r.run(r.input({ agentSelection: sel, ...(requestId !== undefined ? { requestId } : {}) }));
      assert.equal(r.sent.length, 1, name);
      const b = r.sent[0] as unknown as Record<string, unknown>;
      assert.equal(b.status, "failed", name);
      assert.match(String(b.content ?? ""), /unavailable-plugin/, name);
      assert.equal("request-id" in b, false, name);
      assert.equal("refusal-reason" in b, false, name);
    } finally { await r.done(); }
  }
});

test("版 / rev の照合をしない場合: adopted を渡さない時、version 1 の launch、reply の起こし直し", async () => {
  // adopted 無し: version 2 でも照合せずに起こす
  const a = await rig(null);
  try {
    await a.run(a.input({ agentSelection: v2("9.9.9", 99) }));
    assert.equal((a.sent[0] as { status?: string }).status, "ask");
  } finally { await a.done(); }
  // version 1: 採用版を引かない
  const b = await rig(() => undefined);
  try {
    await b.run(b.input({ agentSelection: { version: 1, pluginId: "codex", modelId: "m1", agentOptions: {} } }));
    assert.equal((b.sent[0] as { status?: string }).status, "ask");
    assert.deepEqual(b.asked, []);
  } finally { await b.done(); }
  // reply: launch の後に採用版が変わっても、記録の版のまま起こし直す
  let now = { pluginVersion: "1.2.3", catalogRevision: 7 };
  const c = await rig(() => now);
  try {
    await c.run(c.input({ agentSelection: v2("1.2.3", 7) }));
    now = { pluginVersion: "2.0.0", catalogRevision: 8 };
    const hit = (await stateStore(c.ws).findByWorkerId("w-v2a"))!;
    await c.run(resumeInput(hit, "答え"), "reply");
    assert.equal(c.sent.length, 2);
    assert.equal((c.sent[1] as { status?: string }).status, "ask");
    assert.deepEqual((await stateStore(c.ws).findByWorkerId("w-v2a"))!.state.agent_selection, v2("1.2.3", 7));
  } finally { await c.done(); }
});

test("記録の検査: request_id は文字列だけ。version 2 の selection はそのまま読める", () => {
  const base = { worker_id: "w-1", session_id: "s-1", parent_id: "cap-1", ws: "ws://127.0.0.1:1/x", last_started_at: null, last_finished_at: null };
  const ok = parseWorkerState({ ...base, request_id: "req-1", agent_selection: v2("1.2.3", 7) });
  assert.equal(ok?.request_id, "req-1");
  assert.deepEqual(ok?.agent_selection, v2("1.2.3", 7));
  assert.equal(parseWorkerState({ ...base, request_id: 5 }), undefined);
  assert.equal(parseWorkerState(base)?.request_id, undefined);
});

test("待ちの列の file: version 2 の selection と requestId を持ったまま読み戻せる。requestId の形が違う物は読み飛ばす", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-v2-pending-"));
  try {
    const mk = (n: number, extra: Record<string, unknown>): Job => {
      const workerId = `w-${n.toString(16).padStart(10, "0")}`;
      const input = { workerId, dir: workerDir(ws, "cap-a", workerId), parentId: "cap-a", ws: "ws://c/ws", mode: "new", sessionId: `1111111${n}-1111-4111-8111-111111111111`, prompt: `p${n}`, ...extra };
      return { kind: "launch", parentId: "cap-a", workerId, input, queuedAt: "2026-12-24T00:00:00.000Z", start: async () => {}, abort: () => {} } as unknown as Job;
    };
    await writePending(ws, [mk(1, { agentSelection: v2("1.2.3", 7), requestId: "req-1", model: "m1-value" }), mk(2, { requestId: 5 })]);
    const back = await takePending(ws);
    assert.deepEqual(back.jobs.map((j) => j.input.prompt), ["p1"]);
    assert.deepEqual(back.jobs[0]!.input.agentSelection, v2("1.2.3", 7));
    assert.equal(back.jobs[0]!.input.requestId, "req-1");
    assert.equal(back.skipped, 1);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

// 本番の配線（daemon.ts の makeJob = createWorkerJob）と同じく、dispatcher → queue → job を通す
test("version 2 の launch: dispatcher → queue → job を通した revision-unmatched の断りが、request-id と refusal-reason を対で cap へ運ぶ", { timeout: 30_000 }, async () => {
  const r = await rig(() => ({ pluginVersion: "1.2.3", catalogRevision: 7 }));
  const queue = createWorkQueue({ maxParallel: 1, cpus: () => 1, loadavg1: () => 0 });
  try {
    let settle!: () => void;
    const settled = new Promise<void>((res) => (settle = res));
    const replies: string[] = [];
    const d = createDispatcher({
      workspace: r.ws,
      serverVersion: "0.0.0",
      queue,
      sendToCap: r.deps.sendToCap,
      capabilities: () => r.host.workerCapabilities(),
      makeJob: (input, kind) => createWorkerJob(r.deps, input, kind, settle),
      replyToSender: async (_to, text) => { replies.push(text); },
      log: (m) => { r.logs.push(m); },
    });
    const sel = v2("9.9.9", 7);
    await d.handle({
      text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-main", prompt: "go", ws: "ws://127.0.0.1:1/c", agentSelection: sel, requestId: "req-e2e" }),
      meta: { protocol: "bantou", version: "2.6.1" },
      from_id: "id-center",
      from_name: "center-name",
      mode: "message" as InboundMessage["mode"],
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      settled,
      new Promise<void>((_res, rej) => { timer = setTimeout(() => rej(new Error(`job が終わらない: sent=${JSON.stringify(r.sent)} logs=${r.logs.slice(-6).join(" | ")}`)), 15_000); }),
    ]).finally(() => clearTimeout(timer));
    assert.deepEqual(r.asked, ["codex"], "job が採用版を確かめた（dispatcher は通した）");
    assert.equal(r.sent.length, 1);
    const b = r.sent[0] as unknown as Record<string, unknown>;
    assert.equal(b.status, "failed");
    assert.match(String(b.content ?? ""), /revision-unmatched/);
    assert.deepEqual(readLaunchRefusal(b), { requestId: "req-e2e", reason: "revision-unmatched" });
    assert.deepEqual(replies, [], "送り主（center）へは返さない。断りは cap 宛てだけ");
  } finally { queue.close(); await r.done(); }
});

test("version 2 の launch: unavailable-plugin の断りの理由の対応（auth_missing → auth-missing、probing → preparing。catalog_unavailable と他の code は理由を載せない）", async () => {
  const mk = (probe: () => Promise<ProbeResult>, noCatalog = false): AgentPlugin => ({
    manifest: {
      schemaVersion: 1, id: "codex", label: "codex", transport: "cli",
      capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
      catalog: noCatalog ? null : { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] },
    },
    create: () => ({ probe, start: () => { throw new Error("not used"); } }) as never,
  }) as never;
  const ng = (code: string) => async (): Promise<ProbeResult> => ({ available: false, code, reason: "x" }) as never;
  const up = async (): Promise<ProbeResult> => ({ available: true });
  // [場面, plugin, probe の答えを古くするか, agents.check の code, 断りの理由]
  const cases: Array<[string, AgentPlugin, boolean, string, string | undefined]> = [
    ["認証が無い", mk(ng("auth_missing")), false, "auth_missing", "auth-missing"],
    ["probe の答えが古い", mk(up), true, "probing", "preparing"],
    ["catalog が無い（取得失敗かは判別できない）", mk(up, true), false, "catalog_unavailable", undefined],
    ["実行 file が無い（7 つの理由に対応が無い）", mk(ng("executable_missing")), false, "executable_missing", undefined],
  ];
  for (const [name, plugin, stale, code, reason] of cases) {
    const r = await rig(() => ({ pluginVersion: "1.2.3", catalogRevision: 7 }));
    let t = 1000;
    const host = createAgentHost({ config: r.deps.config, log: () => {}, now: () => t, registry: createRegistry([plugin]) });
    try {
      await host.start();
      if (stale) t += 2 * PROBE_INTERVAL_MS + 1;
      const chk = host.check("codex", "m1", { requireModel: true });
      assert.equal(chk.ok, false, `${name}: 前提（check が通らない）`);
      assert.equal((chk as { code?: string }).code, code, `${name}: 前提の code`);
      (r.deps as { agents: unknown }).agents = host;
      await r.run(r.input({ agentSelection: v2("1.2.3", 7), requestId: "req-u2" }));
      assert.equal(r.sent.length, 1, name);
      const b = r.sent[0] as unknown as Record<string, unknown>;
      assert.equal(b.status, "failed", name);
      assert.match(String(b.content ?? ""), /unavailable-plugin/, name);
      assert.equal(b["request-id"], "req-u2", name);
      if (reason === undefined) assert.equal("refusal-reason" in b, false, name);
      else assert.equal(b["refusal-reason"], reason, name);
      assert.equal(await stateStore(r.ws).findByWorkerId("w-v2a"), undefined, `${name}: 記録を作らない`);
    } finally { host.stop(); await r.done(); }
  }
});
