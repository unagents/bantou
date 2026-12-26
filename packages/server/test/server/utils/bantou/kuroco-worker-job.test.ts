// Issue #85: Kuroco の Worker 接合口を、worker.ts の実 caller（createWorkerJob → runPlugin）経由で動かす。
// 偽物は共通 adapter だけ。registry・guard・createAgentHost・createWorkerJob・state は実物。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRegistry, type AgentHandle, type AgentInstance, type RunRequest, type RunResult, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { loadConfig, type Config } from "../../../../server/utils/bantou/config";
import { kurocoWorkerPlugin, type KurocoWorkerChoice } from "../../../../server/utils/bantou/kuroco-worker";
import { createOutbox } from "../../../../server/utils/bantou/outbox";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { dropStateStore, stateStore } from "../../../../server/utils/bantou/state";
import type { Tracker } from "../../../../server/utils/bantou/tracker";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";

const ID = "kuroco-fixture";
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "kuroco-m1" }] };
const okResult: RunResult = { outcome: "ok", providerSessionId: "kuroco-s1", finalText: "", structuredOutput: { lastType: "report", status: "success", content: "できた" } };

type Seen = { choices: KurocoWorkerChoice[]; reqs: RunRequest[]; signals: AbortSignal[]; closes: number };

async function rig(o: { behavior?: "ok" | "on-abort" | "unconfirmed"; kuroco?: boolean; allowed?: string[]; session?: Partial<Config["session"]>; resume?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "bantou-kuroco-job-test-"));
  const ws = join(dir, "ws");
  await mkdir(ws, { recursive: true });
  const configPath = join(dir, "config.json");
  await writeFile(configPath, JSON.stringify({
    workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
    session: { claude: "/nonexistent/claude", maxParallel: 2 }, agents: { allowed: o.allowed ?? [ID] },
  }));
  const config = await loadConfig(configPath);
  Object.assign(config.session, { capBashSandbox: false, ...(o.session ?? {}) });
  const seen: Seen = { choices: [], reqs: [], signals: [], closes: 0 };
  const adapter = (choice: KurocoWorkerChoice): AgentInstance => {
    seen.choices.push(choice);
    return {
      probe: async () => ({ available: true }),
      start(r: RunRequest, signal: AbortSignal): AgentHandle {
        seen.reqs.push(r); seen.signals.push(signal);
        return {
          capabilities: { interrupt: true, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
          events: (async function* (): AsyncGenerator<RuntimeEvent> {
            if (o.behavior === "on-abort") {
              await new Promise<void>((res) => { if (signal.aborted) res(); else signal.addEventListener("abort", () => res(), { once: true }); });
              yield { kind: "run_end", result: { outcome: "cancelled" } };
              return;
            }
            if (o.behavior === "unconfirmed") {
              yield { kind: "run_end", result: { outcome: "error", reason: "stop_unconfirmed", error: { code: "timed_out", message: "x" } } };
              return;
            }
            yield { kind: "run_end", result: okResult };
          })(),
          send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "x" }),
          interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {},
          close: async () => { seen.closes++; },
        };
      },
    };
  };
  const plugin = kurocoWorkerPlugin({ id: ID, label: "Kuroco fixture", choice: { agent: "fixture-agent", modelKey: "m1" }, catalog, adapter, resume: o.resume ?? true, approval: false, stopGraceMs: 200 });
  const host = createAgentHost({ config, log: () => {}, registry: createRegistry([plugin]), ...(o.kuroco === false ? {} : { kurocoWorkerIds: [ID] }) });
  await host.start();
  const sent: Array<{ to: string; body: CapMessage | CapReport }> = [];
  const deps: WorkerDeps = {
    config, agents: host, mcpUrl: () => "http://127.0.0.1:7902/mcp",
    sendToCap: async (to, body) => { sent.push({ to, body }); },
    makeTracker: (): Tracker => ({ touch: () => {}, refresh: () => {}, setWaiting: () => {}, close: () => {} }),
    log: () => {},
  };
  const input: WorkerRunInput = {
    workerId: "w-kuroco1", dir: join(ws, "cap-main", "w-kuroco1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/center",
    agentSelection: { version: 1, pluginId: ID, modelId: "m1" },
    mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "やること",
  };
  return { ws, config, seen, sent, deps, input, cleanup: async () => { host.stop(); dropStateStore(ws); await rm(dir, { recursive: true, force: true }); } };
}

test("runPlugin 経由: launch の選択・設定を保ったまま adapter へ渡し、report を cap へ 1 回返す。state に選択と provider の会話 id を残す", async () => {
  const r = await rig({ session: { timeoutMs: 60_000, allowedTools: ["Read"], disallowedTools: ["WebFetch"] } });
  try {
    let settled = 0;
    await createWorkerJob(r.deps, r.input, "launch", () => settled++).start();
    assert.equal(r.seen.reqs.length, 1);
    assert.deepEqual(r.seen.choices[0], { agent: "fixture-agent", modelKey: "m1" }, "選択は plugin を載せた時の明示入力のまま");
    const q = r.seen.reqs[0]!;
    assert.equal(q.mode, "worker");
    assert.equal(q.cwd, r.input.dir);
    assert.equal(q.modelValue, "kuroco-m1", "launch の modelId を catalog の value へ解決した物");
    assert.deepEqual(q.input, { text: "やること" });
    assert.equal("timeoutMs" in q, false, "timeoutMs は接合口が持ち、adapter へは渡さない");
    assert.equal(q.closeGraceMs, 12_000, "Kuroco 経路だけ、止める時の猶予を adapter の内部の猶予（10 秒）より長く渡す");
    assert.equal("resumeRef" in q, false);
    assert.equal(q.permissionPolicy.mode, r.config.session.permissionMode);
    assert.equal(q.permissionPolicy.sandbox, false);
    assert.ok(q.permissionPolicy.allowedTools?.includes("Read"), "config の allowedTools を保つ");
    assert.ok(q.permissionPolicy.disallowedTools?.includes("WebFetch"), "config の disallowedTools を保つ");
    assert.ok(q.permissionPolicy.disallowedTools?.includes("Bash(git clone:*)"), "Server の禁止も保つ");
    const bantou = q.mcpServers?.find((m) => m.name === "bantou");
    assert.ok(bantou !== undefined && bantou.type === "http" && bantou.headers?.["x-bantou-worker-id"] === "w-kuroco1");
    assert.equal(r.seen.closes, 1);
    assert.equal(settled, 1);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.to, "cap-main");
    assert.equal(r.sent[0]!.body.status, "success");
    assert.equal(r.sent[0]!.body.content, "できた");
    const st = (await stateStore(dirname(dirname(r.input.dir))).findByWorkerId(r.input.workerId))?.state;
    assert.deepEqual(st?.agent_selection, { version: 1, pluginId: ID, modelId: "m1" });
    assert.equal(st?.provider_session_id, "kuroco-s1");
    assert.equal(st?.session_id, r.input.sessionId, "Claude 用の session_id は書き換えない");
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: reply の起こし直しは記録の選択と provider の会話 id（resumeRef）で同じ plugin を動かす", async () => {
  const r = await rig();
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    const hit = await stateStore(dirname(dirname(r.input.dir))).findByWorkerId(r.input.workerId);
    assert.ok(hit !== undefined);
    const again = resumeInput(hit, "答え");
    assert.deepEqual(again.agentSelection, { version: 1, pluginId: ID, modelId: "m1" });
    await createWorkerJob(r.deps, again, "reply").start();
    assert.equal(r.seen.reqs.length, 2);
    assert.equal(r.seen.reqs[1]!.resumeRef, "kuroco-s1");
    assert.deepEqual(r.seen.reqs[1]!.input, { text: "答え" });
    assert.deepEqual(r.seen.choices[1], { agent: "fixture-agent", modelKey: "m1" });
    assert.equal(r.sent.length, 2);
    assert.equal(r.sent[1]!.body.status, "success");
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: capBashSandbox が true なら adapter を起動せず、failed を 1 回だけ返す", async () => {
  const r = await rig({ session: { capBashSandbox: true } });
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.equal(r.seen.reqs.length, 0);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.body.status, "failed");
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: config の timeoutMs で adapter を abort し、close の後に failed を 1 回だけ返す", async () => {
  const r = await rig({ behavior: "on-abort", session: { timeoutMs: 50 } });
  try {
    const t0 = Date.now();
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.ok(Date.now() - t0 >= 45);
    assert.equal(r.seen.signals[0]!.aborted, true);
    assert.equal(r.seen.closes, 1);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.body.status, "failed");
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: 許可（agents.allowed）に無ければ起こさず、unavailable-plugin の failed を 1 回返す", async () => {
  const r = await rig({ allowed: ["claude"] });
  try {
    await createWorkerJob(r.deps, r.input, "launch").start();
    assert.equal(r.seen.reqs.length, 0);
    assert.equal(r.sent.length, 1);
    assert.equal(r.sent[0]!.body.status, "failed");
    assert.match(String(r.sent[0]!.body.content), /unavailable-plugin/);
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: stop（job の abort）は adapter の signal へ伝わり、結果は cap へ送らない", async () => {
  const r = await rig({ behavior: "on-abort" });
  try {
    const job = createWorkerJob(r.deps, r.input, "launch");
    const p = job.start();
    const end = Date.now() + 5_000;
    while (r.seen.reqs.length === 0) { if (Date.now() > end) throw new Error("adapter が起動しない"); await new Promise<void>((res) => setTimeout(res, 10)); }
    job.abort();
    await p;
    assert.equal(r.seen.signals[0]!.aborted, true);
    assert.equal(r.seen.closes, 1);
    assert.equal(r.sent.length, 0);
  } finally { await r.cleanup(); }
});

test("runPlugin 経由: 結果は送信箱に固定の report-id で残り、cap が居ない間と daemon の起こし直しの後も同じ id で 1 通だけ届く", async () => {
  const r = await rig();
  const clock = { t: 1_000_000 };
  const state = { down: true };
  const wire: Array<{ to: string; text: string }> = [];
  const build = () => createOutbox({
    workspace: r.ws,
    send: async (to, text) => {
      if (state.down) throw new Error(`Peer "${to}" not found`);
      wire.push({ to, text });
      return { to_id: "peer-1" };
    },
    brokerVersion: async () => "0.14.3",
    peerAlive: async () => true,
    log: () => {},
    now: () => clock.t,
  });
  const files = async (): Promise<string[]> => (await readdir(join(r.ws, "outbox")).catch(() => [] as string[])).filter((f) => f.endsWith(".json"));
  const a = await build();
  let b: Awaited<ReturnType<typeof build>> | undefined;
  try {
    await createWorkerJob({ ...r.deps, outbox: a }, r.input, "launch").start();
    await a.flush();
    assert.equal(r.seen.reqs.length, 1, "adapter は 1 回だけ動く");
    assert.equal(r.sent.length, 0, "送信箱が在る時は sendToCap で直接送らない");
    assert.equal(wire.length, 0, "cap が居ない間は届かない");
    assert.equal(a.has(r.input.workerId), true);
    const kept = await files();
    assert.equal(kept.length, 1, "結果は file に 1 件残る");
    const stored = JSON.parse(await readFile(join(r.ws, "outbox", kept[0]!), "utf8")) as { body: Record<string, unknown> };
    const id = String(stored.body["report-id"]);
    assert.match(id, /^r-w-kuroco1-\d+$/);
    // daemon の起こし直し: 送信箱を作り直しても同じ項目が残り、adapter は動かし直さない
    a.close();
    b = await build();
    assert.equal(b.has(r.input.workerId), true);
    state.down = false;
    await b.flush();
    assert.equal(wire.length, 1);
    assert.equal(wire[0]!.to, "cap-main");
    const body = JSON.parse(wire[0]!.text) as Record<string, unknown>;
    assert.equal(body["report-id"], id, "送り直しでも report-id は変わらない");
    assert.equal(body["worker-id"], r.input.workerId);
    assert.equal(body.status, "success");
    assert.equal(body.content, "できた");
    clock.t += 600_000;
    await b.flush();
    assert.equal(wire.length, 1, "届いた後は送り直さない");
    assert.equal((await files()).length, 0);
    assert.equal(r.seen.reqs.length, 1);
  } finally { a.close(); b?.close(); await r.cleanup(); }
});

test("runPlugin 経由: closeGraceMs と終了未確認の印は、host に Kuroco と明示した id だけに付く。明示の無い同じ形（transport が sdk）の plugin には付かない", async () => {
  for (const kuroco of [true, false]) {
    const r = await rig({ behavior: "unconfirmed", kuroco });
    try {
      await createWorkerJob(r.deps, r.input, "launch").start();
      assert.equal(r.seen.reqs.length, 1, `kuroco=${kuroco}`);
      assert.equal(r.seen.reqs[0]!.closeGraceMs, kuroco ? 12_000 : undefined, `kuroco=${kuroco}`);
      const st = (await stateStore(dirname(dirname(r.input.dir))).findByWorkerId(r.input.workerId))?.state;
      assert.equal(st?.stop_unconfirmed, kuroco ? true : undefined, `kuroco=${kuroco}`);
      assert.equal(r.sent.length, 1, `kuroco=${kuroco}`);
    } finally { await r.cleanup(); }
  }
});
