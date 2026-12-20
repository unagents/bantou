// AP14-12 B: 選択 = codex の worker の通し（質問・承認・却下・中断・再起動・再開）。rig は remote-agent-link.test.ts と同じ（偽の broker・本物の Center の remotes・本物の Server の daemon・偽の codex）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createRegistry, type AgentRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { ctlPlugin, type PluginStart } from "../../server/test/helpers/ctl-daemon";
import type { InboundMessage } from "@unagents/messenger-client";
import { startDaemon, type DaemonDeps } from "../../server/server/utils/bantou/daemon";
import { createAgentHost } from "../../server/server/utils/bantou/agents";
import { loadConfig } from "../../server/server/utils/bantou/config";
import { withFakeClaude } from "../../server/test/helpers/fake-claude";
import { readRemoteAgents } from "../src/remote-agent-record";
import { createRemoteManager, type RemoteRecord } from "../src/remotes";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer } from "../src/server-link";
import { createWorkerTracker } from "../src/worker-ws";

const FAKE_CODEX = fileURLToPath(new URL("../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
/** .test-tmp が無い（clean な checkout の最初）時も作ってから mkdtemp する。 */
const tmpDir = async (prefix: string): Promise<string> => { const root = join(process.cwd(), ".test-tmp"); await mkdir(root, { recursive: true }); return mkdtemp(join(root, prefix)); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const stubMcp: DaemonDeps["startMcp"] = async () => ({ port: 1, close: async () => {} });
const CODEX_TEXT = JSON.stringify({ lastType: "report", status: "success", content: "codex done" });

const jaiStarts: PluginStart[] = [];
let armed = false;
let flipped = false;
interface Cap { to: string; body: Record<string, unknown> }

let picked: { pluginId: string; modelId: string } | undefined;
/** 在れば、picked の代わりに session の記録の remoteAgents そのもの（読めない記録の場面）。 */
let rawRecord: { value: unknown } | undefined;

async function rig(opts: { allowed: string[]; legacy?: boolean; mode?: string; dirOverride?: string; env?: Record<string, string>; maxParallel?: number }) {
  await mkdir(join(process.cwd(), ".test-tmp"), { recursive: true });
  const dir = opts.dirOverride ?? await mkdtemp(join(process.cwd(), ".test-tmp", "lifecycle-"));
  const ws = join(dir, "ws");
  await mkdir(ws, { recursive: true });
  const configPath = join(dir, "config.json");
  const writeConfig = async (allowed: string[]): Promise<void> => {
    await writeFile(configPath, JSON.stringify({
      workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
      session: { claude: "/nonexistent/claude", maxParallel: opts.maxParallel ?? 2, env: { ...opts.env, FAKE_MODE: opts.mode ?? "ok", FAKE_TEXT: CODEX_TEXT } },
      agents: { allowed },
    }));
  };
  await writeConfig(opts.allowed);

  // loopback の broker: 名前 → 受け口。server 側と center 側の client は、ここを通してだけ話す
  const inbox = new Map<string, (m: InboundMessage) => void>();
  const caps: Cap[] = [];
  let serverName = "";
  let serverPeerId = "srv-id-1";
  let centerHandler: (m: LinkInbound) => void | Promise<void> = () => {};
  let legacy = opts.legacy === true;
  const sentLaunches: Array<Record<string, unknown>> = [];
  // 答え方（AP9-13）: normal / malformed（能力の形が崩れた）/ silent（答えない）/ swapped（別の peer id の旧い Server に入れ替わった）
  let answerMode: "normal" | "malformed" | "silent" | "swapped" = "normal";
  const toCenter = (text: string, meta: unknown): void => {
    let t = text;
    {
      const b = JSON.parse(text) as Record<string, unknown>;
      if (b.order === "server-info") {
        if (answerMode === "silent") return;
        if (answerMode === "malformed") { b.workerCapabilities = { launchSchemaVersion: 1, agents: [{ pluginId: "claude", models: "oops" }] }; t = JSON.stringify(b); }
        if (answerMode === "swapped") { delete b.plugins; delete b.workerCapabilities; b.version = "2.4.0"; t = JSON.stringify(b); serverPeerId = "srv-id-swapped"; }
      }
    }
    if (legacy) {
      // protocol 2.4.0 の fixture: plugins の無い server-info（version 2.4.0）
      const b = JSON.parse(text) as Record<string, unknown>;
      if (b.order === "server-info") { delete b.plugins; delete b.workerCapabilities; b.version = "2.4.0"; t = JSON.stringify(b); }
    }
    setTimeout(() => void centerHandler({ from_name: serverName, from_id: serverPeerId, text: t, meta: meta as never }), 1);
  };
  const serverClient = (() => ({
    peer: { id: serverPeerId },
    onMessage: (h: (m: InboundMessage) => void) => void inbox.set("server", h),
    connect: async () => {},
    setProtocol: async () => ({ name: "bantou", version: "2.6.0", hash: "h" }),
    unsetProtocol: async () => {},
    listPeers: async () => [],
    send: async (to: string, text: string, _d?: string, meta?: unknown) => {
      if (to === "center" || to.startsWith("bantou-center")) toCenter(text, meta);
      else caps.push({ to, body: JSON.parse(text) as Record<string, unknown> });
    },
    close: async () => {},
  })) as unknown as NonNullable<DaemonDeps["createClient"]>;

  const mkHost = async () => {
    const config = await loadConfig(configPath);
    const registry = createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [FAKE_CODEX], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } });
    const runs: unknown[] = [];
    const base = withFakeClaude(registry, { run: async (o) => { runs.push(o); return { ok: true, sessionId: (o as { sessionId: string }).sessionId, resultText: "", structuredOutput: { lastType: "report", status: "success", content: "claude done" }, durationMs: 1 } as never; } }, config);
    const jai = createRegistry([ctlPlugin("jai", jaiStarts)]);
    const reg: AgentRegistry = {
      ids: () => [...base.ids(), "jai"],
      manifests: () => [...base.manifests(), jai.manifest("jai")],
      manifest: (id) => (id === "jai" ? jai : base).manifest(id),
      create: (id, deps) => (id === "jai" ? jai : base).create(id, deps),
    };
    const real = createAgentHost({ config, log: () => {}, registry: reg });
    // 照合の直後に能力が替わる（e）: armFlip の後の最初の能力の答えの直後から、Server は plugin を断る
    const host: typeof real = {
      ...real,
      workerCapabilities: () => { const c = real.workerCapabilities(); if (armed) { armed = false; flipped = true; } return c; },
      check: (id, m, o) => (flipped && id !== "claude" ? { ok: false, code: "not_allowed", message: `${id} は使えない: 能力が替わった（test）` } : real.check(id, m, o)),
    };
    return { host, runs };
  };
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  let claudeRuns: unknown[] = [];
  const startServer = async (): Promise<void> => {
    const { host, runs } = await mkHost();
    claudeRuns = runs;
    daemon = await startDaemon(configPath, { machineId: () => "m", serverVersion: "2.6.0", startMcp: stubMcp, createClient: serverClient, agents: host, cpus: () => 4, loadavg1: () => 0 });
    serverName = daemon.name;
  };
  await startServer();

  const centerClient: LinkClient = {
    connect: async () => {},
    close: async () => {},
    send: async (_to, text, _d, meta) => {
      { const b = JSON.parse(text) as Record<string, unknown>; if (b.order === "launch") sentLaunches.push(b); }
      inbox.get("server")!({ text, meta, from_id: "center-id", from_name: "bantou-center-t", mode: "pull" } as unknown as InboundMessage);
      return {};
    },
    listPeers: async () => [{ id: serverPeerId, name: serverName } as LinkPeer],
    onMessage: (h) => { centerHandler = h; return () => {}; },
    peer: { id: "center-id" },
  };
  const link = createServerLink({ name: "bantou-center-t", log: () => {}, clientFactory: () => centerClient });
  let saved: RemoteRecord[] = [];
  const mkManager = () => createRemoteManager({
    link,
    store: { load: async () => structuredClone(saved), save: async (x: RemoteRecord[]) => void (saved = structuredClone(x)) },
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => "ws://127.0.0.1:9/ws/worker?token=t",
    workerArgs: () => [],
    agentSelections: () => readRemoteAgents(rawRecord ? rawRecord.value : picked && [{ server: serverName, ...picked }]),
    summaryCheckMs: 0,
  });
  let manager = mkManager();
  await link.connect();
  await manager.restore();
  picked = undefined; rawRecord = undefined; armed = false; flipped = false; jaiStarts.length = 0;
  const waitCap = async (n: number): Promise<Cap[]> => {
    const end = Date.now() + 15_000;
    while (caps.length < n) { if (Date.now() > end) throw new Error(`cap に届かない: ${caps.length}/${n}`); await sleep(20); }
    return caps;
  };
  return {
    dir, get manager() { return manager; }, restartCenter: async () => { manager.close(); manager = mkManager(); await manager.restore(); }, link, caps, waitCap, sentLaunches, jaiStarts, arm: () => void (armed = true),
    rawLaunch: (b: Record<string, unknown>) => inbox.get("server")!({ text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", ...b }), meta: { protocol: "bantou", version: "2.4.0" }, from_id: "center-id", from_name: "bantou-center-old", mode: "pull" } as unknown as InboundMessage), claudeRuns: () => claudeRuns, setLegacy: (v: boolean) => void (legacy = v),
    name: () => serverName, peerId: () => serverPeerId, setAnswer: (m: typeof answerMode) => void (answerMode = m),
    restartServer: async (allowed: string[]) => {
      await daemon?.stop();
      await writeConfig(allowed);
      serverPeerId = "srv-id-2";
      await startServer();
    },
    // 台の片付け: 動いたままの worker は daemon.stop では止まらない（次の起動で続ける設計）ので、先に remote_stop で止め、manager・link を閉じてから daemon を止める（残すと node の process が終わらない）
    done: async () => { await manager.stop({ owner: "pm1", server: serverName }).catch(() => {}); manager.close(); await link.close().catch(() => {}); await sleep(300); await daemon?.stop(); await rm(dir, { recursive: true, force: true }); },
  };
}

type R = Awaited<ReturnType<typeof rig>>;
const pick = (pluginId: string, modelId: string) => { picked = { pluginId, modelId }; };
const send = (r: R) => r.manager.send({ owner: "pm1", server: r.name(), prompt: "do" } as never);
const quiet = (): Promise<void> => sleep(300);
/** 条件で待つ（上限 10 秒。過ぎたら何を待ったかを出す）。 */
const until = async (what: string, ok: () => boolean): Promise<void> => {
  const end = Date.now() + 10_000;
  while (!ok()) { if (Date.now() > end) throw new Error(`待ちが 10 秒を過ぎた: ${what}`); await sleep(20); }
};
const readJson = async (f: string): Promise<{ method: string; params: Record<string, unknown> } | undefined> => readFile(f, "utf8").then((t) => JSON.parse(t) as never, () => undefined);

// codex の worker は質問・承認を自分で断る（workerServerReply）ので、結果は 1 回。cap の返信（answer / approve / reject）は、終わった worker を同じ codex・同じ thread で続ける
for (const mode of ["ask-q", "ask-cmd", "ask-cmd-deny", "ask-perm"]) {
  test(`B. ${mode}: 結果が 1 回。続きの返信 answer・approve・reject は同じ codex の thread を続け、Claude は動かない。選択を Claude に替えても同じ`, { timeout: 60_000 }, async () => {
    const dir0 = await tmpDir("lifecycle-env-");
    const echo = join(dir0, "thread.json");
    const r = await rig({ allowed: ["claude", "codex"], mode, env: { FAKE_THREADECHO: echo } });
    try {
      pick("codex", "m1");
      await send(r);
      await r.waitCap(1); await quiet();
      const first = r.caps.length;
      assert.equal(first, 1, "結果は 1 回");
      const wid = String(r.caps[0]!.body["worker-id"]);
      const book = JSON.parse(await readFile(join(r.dir, "ws", "pm1-cap", "plugin-state.json"), "utf8")) as { workers: Array<{ worker_id: string; session_id: string }> };
      const workerId = book.workers.find((w) => w.worker_id === wid)!.session_id;
      assert.equal((await readJson(echo))?.method, "thread/start");
      pick("claude", "m1"); // 途中で選択を替える
      let n = first;
      for (const order of ["answer", "approve", "reject"] as const) {
        await r.manager.reply({ owner: "pm1", server: r.name(), session_id: workerId, order, ...(order === "answer" ? { content: "yes" } : {}) } as never);
        await r.waitCap(n + 1); await quiet();
        n += 1;
        assert.equal(r.caps.length, n, `${order} の結果は 1 回`);
        const t = await readJson(echo);
        assert.equal(t?.method, "thread/resume", `${order}: 前の thread を続ける`);
        assert.equal(t?.params.threadId, "th-1");
      }
      assert.equal(r.claudeRuns().length, 0, "Claude は動かない（前のエージェントの会話を新しいエージェントに渡さない）");
    } finally { await r.done(); await rm(dir0, { recursive: true, force: true }); }
  });
}

test("B. 作業中に remote_stop: worker が終わり「成功」は届かない。控えが消える", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], mode: "hang" });
  try {
    pick("codex", "m1");
    await send(r);
    await until("控えが 1 件", () => r.manager.list().length === 1);
    await quiet();
    const stopped = await r.manager.stop({ owner: "pm1", server: r.name() });
    assert.equal(stopped.sent, true);
    await quiet();
    assert.deepEqual(r.manager.list(), [], "控えが消える");
    await sleep(500);
    assert.ok(!r.caps.some((c) => c.body.status === "success"), `成功は届かない: ${JSON.stringify(r.caps.map((c) => c.body))}`);
    assert.ok(r.caps.length <= 1, `結果は多くて 1 回: ${r.caps.length}`);
  } finally { await r.done(); }
});

test("B. 同じ cap への続きの remote_send: 選んだエージェント・モデルで届く。選択を消した後は Claude", { timeout: 60_000 }, async () => {
  const dir0 = await tmpDir("lifecycle-env-");
  const echo = join(dir0, "thread.json");
  const r = await rig({ allowed: ["claude", "codex"], mode: "ok", env: { FAKE_THREADECHO: echo } });
  try {
    pick("codex", "m1");
    await send(r); await r.waitCap(1); await quiet();
    await send(r); await r.waitCap(2); await quiet();
    assert.deepEqual(r.sentLaunches.map((l) => l.agentSelection), [{ version: 1, pluginId: "codex", modelId: "m1" }, { version: 1, pluginId: "codex", modelId: "m1" }]);
    // Server の決まり: remote_send は毎回新しい worker・新しい thread（前の会話は続けない。続きは worker_reply = answer / approve / reject）
    assert.equal((await readJson(echo))?.method, "thread/start");
    assert.equal(r.claudeRuns().length, 0);
    picked = undefined;
    await send(r); await r.waitCap(3); await quiet();
    assert.equal(r.claudeRuns().length, 1, "選択を消した後は今までどおり Claude");
    assert.equal("agentSelection" in r.sentLaunches[2]!, false);
  } finally { await r.done(); await rm(dir0, { recursive: true, force: true }); }
});

test("A. Server 再起動（hang）: 途中の作業は failed が 1 回・success は 0 回、2 通目も codex で launch される。後片付けの後に process が終わる", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], mode: "hang" });
  try {
    pick("codex", "m1"); await send(r);
    await until("控えが 1 件", () => r.manager.list().length === 1);
    await r.restartServer(["claude", "codex"]);
    await until("途中の作業の failed が 1 回", () => r.caps.some((c) => c.body.status === "failed"));
    await quiet();
    assert.equal(r.caps.filter((c) => c.body.status === "failed").length, 1);
    assert.equal(r.caps.filter((c) => c.body.status === "success").length, 0);
    await send(r);
    await until("2 通目の launch", () => r.sentLaunches.length === 2);
    assert.deepEqual(r.sentLaunches[1]!.agentSelection, { version: 1, pluginId: "codex", modelId: "m1" });
  } finally { await r.done(); }
});

test("B. 作業中に Center が再起動: 控えが戻り、結果が 1 回届き、次の remote_send も選んだエージェントで動く", { timeout: 60_000 }, async () => {
  const dir0 = await tmpDir("lifecycle-env-");
  const gate = join(dir0, "gate");
  const r = await rig({ allowed: ["claude", "codex"], mode: "ok", env: { FAKE_GATE: gate } });
  try {
    pick("codex", "m1"); await send(r);
    await until("控えが 1 件", () => r.manager.list().length === 1);
    const before = r.manager.list().map((x) => x.name);
    await r.restartCenter();
    assert.deepEqual(r.manager.list().map((x) => x.name), before, "控えが戻る");
    await writeFile(gate, "1");
    await r.waitCap(1); await quiet();
    assert.equal(r.caps.length, 1, "結果は 1 回");
    assert.equal(r.caps[0]!.body.status, "success");
    await send(r); await r.waitCap(2); await quiet();
    assert.equal(r.caps.length, 2);
    assert.deepEqual(r.sentLaunches.map((l) => l.agentSelection), [{ version: 1, pluginId: "codex", modelId: "m1" }, { version: 1, pluginId: "codex", modelId: "m1" }]);
    assert.equal(r.claudeRuns().length, 0, "Claude は動かない");
  } finally { await r.done(); await rm(dir0, { recursive: true, force: true }); }
});

test("B. 作業中に Server が再起動（同時実行 1・途中 1 件・待ち 1 件）: 途中の作業は failed が 1 回、待ちの作業は選んだエージェントで 1 回動く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], mode: "hang", maxParallel: 1 });
  try {
    pick("codex", "m1"); await send(r);
    await until("途中の作業が動いている", () => r.manager.list().length === 1);
    await quiet();
    picked = undefined; // 待ちは選択なし = Claude
    await r.manager.send({ owner: "pm2", server: r.name(), prompt: "do" } as never);
    await until("launch 2 通", () => r.sentLaunches.length === 2);
    await quiet();
    assert.equal(r.claudeRuns().length, 0, "待ちの間は Claude は動かない");
    await r.restartServer(["claude", "codex"]);
    await until("待ちの作業が Claude で動く", () => r.claudeRuns().length === 1);
    await until("途中の作業の failed が 1 回", () => r.caps.filter((c) => c.body.status === "failed").length >= 1);
    await quiet();
    assert.equal(r.caps.filter((c) => c.body.status === "failed").length, 1, "failed は 1 回");
    assert.equal(r.claudeRuns().length, 1, "待ちの作業は 1 回だけ動く");
    assert.equal(r.caps.filter((c) => c.body.status === "success").length, 1, "待ちの作業の結果は 1 回");
  } finally { await r.done(); }
});
