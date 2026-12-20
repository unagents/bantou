import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { withFakeClaude } from "../../../helpers/fake-claude";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { interpretAgentResult, type CapMessage, type CapReport } from "../../../../server/utils/bantou/result";
import { dropStateStore, parseWorkerState, stateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

const FAKE = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const OK_TEXT = JSON.stringify({ lastType: "message", status: "ask", content: "どちらにしますか" });

async function rig(allowed: string[], env: Record<string, string> = {}) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-switch-test-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: { FAKE_MODE: "ok", FAKE_TEXT: OK_TEXT, ...env } },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed },
  };
  const registry = createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } });
  const claudeRuns: unknown[] = [];
  const host = createAgentHost({ config, log: () => {}, registry: withFakeClaude(registry, { run: async (o) => { claudeRuns.push(o); return { ok: false, detail: "fake", timedOut: false, signal: null, sessionMissing: false, durationMs: 1 } as never; } }, config) });
  await host.start();
  const sent: Array<CapMessage | CapReport> = [];
  const settling = new Set<Promise<void>>();
  const settlingAtSend: number[] = [];
  const deps: WorkerDeps = {
    config,
    agents: host,
    mcpUrl: () => "http://127.0.0.1:1/mcp",
    sendToCap: async (_to, b) => { settlingAtSend.push(settling.size); sent.push(b); },
    makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: () => {},
    settling,
  };
  const input = (over: Partial<WorkerRunInput> = {}): WorkerRunInput => ({
    workerId: "w-sw1", dir: join(ws, "cap-main", "w-sw1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c",
    mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go", ...over,
  });
  const run = async (i: WorkerRunInput, kind: "launch" | "reply" = "launch") => {
    await new Promise<void>((r) => void createWorkerJob(deps, i, kind, r).start());
  };
  return { ws, host, sent, settlingAtSend, claudeRuns, input, run, done: async () => { host.stop(); dropStateStore(ws); await rm(ws, { recursive: true, force: true }); } };
}

test("許可した codex の launch: 結果は 1 回、state に plugin・model・provider の会話の id、reply は同じ thread を再開する", async () => {
  const r = await rig(["claude", "codex"]);
  try {
    const i = r.input({ pluginId: "codex", modelId: "m1" });
    await r.run(i);
    assert.equal(r.sent.length, 1);
    assert.deepEqual(r.sent[0], { "session-id": i.sessionId, status: "ask", content: "どちらにしますか" });
    const hit = (await stateStore(r.ws).findByWorkerId("w-sw1"))!;
    assert.equal(hit.state.plugin_id, "codex");
    assert.equal(hit.state.model_id, "m1");
    assert.equal(hit.state.model, "m1-value");
    assert.equal(hit.state.provider_session_id, "th-1");
    assert.equal(r.claudeRuns.length, 0);
    // 再開: 保存した plugin・model・thread を使う（server の再起動を真似て記録を読み直す）
    dropStateStore(r.ws);
    const hit2 = (await stateStore(r.ws).findBySession(i.sessionId))!;
    const ri = resumeInput(hit2, "答え");
    assert.deepEqual([ri.pluginId, ri.modelId, ri.providerSessionId, ri.model, ri.mode], ["codex", "m1", "th-1", "m1-value", "resume"]);
    await r.run(ri, "reply");
    assert.equal(r.sent.length, 2);
    assert.equal((await stateStore(r.ws).findByWorkerId("w-sw1"))!.state.provider_session_id, "th-1");
    assert.equal(r.claudeRuns.length, 0);
  } finally { await r.done(); }
});

test("断る launch: 許可していない・未知・model 省略・catalog に無い model・使えない plugin は、起こさずに failed をちょうど 1 回", async () => {
  const cases: Array<[string[], Partial<WorkerRunInput>, RegExp]> = [
    [["claude"], { pluginId: "codex", modelId: "m1" }, /許可していない/],
    [["claude", "codex"], { pluginId: "nope", modelId: "m1" }, /知らない/],
    [["claude", "codex"], { pluginId: "codex" }, /modelId が要る/],
    [["claude", "codex"], { pluginId: "codex", modelId: "zzz" }, /catalog に無い/],
    [["claude"], { pluginId: "jai", modelId: "m1" }, /知らない/],
  ];
  for (const [allowed, over, re] of cases) {
    const r = await rig(allowed);
    try {
      await r.run(r.input(over));
      assert.equal(r.sent.length, 1, JSON.stringify(over));
      assert.equal((r.sent[0] as CapReport).status, "failed");
      assert.match((r.sent[0] as CapReport).content, re);
      assert.equal(await stateStore(r.ws).findByWorkerId("w-sw1"), undefined);
      assert.equal(r.claudeRuns.length, 0);
    } finally { await r.done(); }
  }
});

test("使えない plugin（実行 file が無い）は理由つきで断り、server-info の plugins にも理由が載る（path は載せない）", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-switch-test-"));
  try {
    const config: Config = { workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" }, session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2 }, update: { ...DEFAULT_UPDATE }, agents: { allowed: ["claude", "codex"] } };
    const registry = createBuiltinRegistry({ claude: { findExecutable: async () => null }, codex: { resolve: async () => ({ ok: false as const, reason: "/secret/path not found" }) }, catalogs: { codex: catalog } });
    const host = createAgentHost({ config, log: () => {}, registry });
    await host.start();
    const list = host.plugins();
    host.stop();
    assert.deepEqual(list.map((p) => [p.id, p.available]), [["claude", false], ["codex", false]]);
    assert.ok(list.every((p) => p.reason && !JSON.stringify(p).includes("/nonexistent") && !JSON.stringify(p).includes("/secret")));
    const chk = host.check("claude", undefined, { requireModel: false });
    assert.equal(chk.ok, false);
  } finally { dropStateStore(ws); await rm(ws, { recursive: true, force: true }); }
});

test("pluginId の無い古い launch は今の runner の経路のまま、state に新しい項目が付かない", async () => {
  const r = await rig(["claude"]);
  try {
    await r.run(r.input({ model: "sonnet" }));
    assert.equal(r.claudeRuns.length, 1);
    assert.equal((r.claudeRuns[0] as { model: string }).model, "sonnet");
    const st = (await stateStore(r.ws).findByWorkerId("w-sw1"))!.state;
    assert.equal("plugin_id" in st || "model_id" in st || "provider_session_id" in st, false);
  } finally { await r.done(); }
});

test("state: 項目の無い古い記録は Claude として読める。新しい項目は残る", () => {
  const base = { worker_id: "w-a", session_id: "s", parent_id: "c", ws: "ws://x", last_started_at: null, last_finished_at: null };
  const old = parseWorkerState(base)!;
  assert.equal(old.plugin_id, undefined);
  assert.equal(resumeInput({ capName: "c", dir: "/d", state: old }, "p").pluginId, undefined);
  const nw = parseWorkerState({ ...base, plugin_id: "codex", model_id: "m1", provider_session_id: "th" })!;
  assert.deepEqual([nw.plugin_id, nw.model_id, nw.provider_session_id], ["codex", "m1", "th"]);
});

test("結果の理由: 短い日本語で、token・path を含まない", () => {
  for (const code of ["output_invalid", "auth_missing", "permission_denied", "executable_missing", "timed_out"] as const) {
    const c = interpretAgentResult({ outcome: "error", error: { code, message: "/home/x/.secret token=abc" } }, "s") as CapReport;
    assert.equal(c.status, "failed");
    assert.ok(!c.content.includes("/home") && !c.content.includes("token"), c.content);
    assert.ok(c.content.length < 200);
  }
  assert.deepEqual(interpretAgentResult({ outcome: "ok", structuredOutput: { lastType: "report", status: "success", content: "x" } }, "s"), { status: "success", content: "x" });
  assert.equal((interpretAgentResult({ outcome: "ok", finalText: "x" }, "s") as CapReport).status, "failed");
});

test("plugin の依頼を断る失敗の知らせは、server の停止の待ち（settling）に入った状態で送る。終われば外れる", async () => {
  const r = await rig(["claude"]); // codex は許可しない = 断る
  try {
    await r.run(r.input({ pluginId: "codex", modelId: "m1" }));
    assert.equal(r.sent.length, 1);
    assert.equal((r.sent[0] as CapReport).status, "failed");
    assert.deepEqual(r.settlingAtSend, [1]);
  } finally {
    await r.done();
  }
});
