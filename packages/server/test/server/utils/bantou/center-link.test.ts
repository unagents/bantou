// AP9-6 項目 2: 実際の center（server-link・remotes）と実際の server（daemon）を、test の中の loopback の broker でつなぐ。
// cap に届く答え（message / report）まで見る。偽物は「broker（の配送）」「Claude の runner」「Codex の app-server（fixture）」だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import type { InboundMessage } from "@unagents/messenger-client";
import { startDaemon, type DaemonDeps } from "../../../../server/utils/bantou/daemon";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { loadConfig } from "../../../../server/utils/bantou/config";
import { withFakeClaude } from "../../../helpers/fake-claude";
import { createRemoteManager, type RemoteRecord } from "../../../../../center/src/remotes";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer } from "../../../../../center/src/server-link";
import { createWorkerTracker } from "../../../../../center/src/worker-ws";

const FAKE_CODEX = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const stubMcp: DaemonDeps["startMcp"] = async () => ({ port: 1, close: async () => {} });
const CODEX_TEXT = JSON.stringify({ lastType: "report", status: "success", content: "codex done" });

interface Cap { to: string; body: Record<string, unknown> }

async function rig(opts: { allowed: string[]; legacy?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), "bantou-center-link-"));
  const ws = join(dir, "ws");
  await mkdir(ws, { recursive: true });
  const configPath = join(dir, "config.json");
  const writeConfig = async (allowed: string[]): Promise<void> => {
    await writeFile(configPath, JSON.stringify({
      workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" },
      session: { claude: "/nonexistent/claude", maxParallel: 2, env: { FAKE_MODE: "ok", FAKE_TEXT: CODEX_TEXT } },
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
  const toCenter = (text: string, meta: unknown): void => {
    let t = text;
    if (legacy) {
      // protocol 2.4.0 の fixture: plugins の無い server-info（version 2.4.0）
      const b = JSON.parse(text) as Record<string, unknown>;
      if (b.order === "server-info") { delete b.plugins; b.version = "2.4.0"; t = JSON.stringify(b); }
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
    const host = createAgentHost({ config, log: () => {}, registry: withFakeClaude(registry, { run: async (o) => { runs.push(o); return { ok: true, sessionId: (o as { sessionId: string }).sessionId, resultText: "", structuredOutput: { lastType: "report", status: "success", content: "claude done" }, durationMs: 1 } as never; } }, config) });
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
      inbox.get("server")!({ text, meta, from_id: "center-id", from_name: "bantou-center-t", mode: "pull" } as unknown as InboundMessage);
      return {};
    },
    listPeers: async () => [{ id: serverPeerId, name: serverName } as LinkPeer],
    onMessage: (h) => { centerHandler = h; return () => {}; },
    peer: { id: "center-id" },
  };
  const link = createServerLink({ name: "bantou-center-t", log: () => {}, clientFactory: () => centerClient });
  let saved: RemoteRecord[] = [];
  const manager = createRemoteManager({
    link,
    store: { load: async () => structuredClone(saved), save: async (x: RemoteRecord[]) => void (saved = structuredClone(x)) },
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => "ws://127.0.0.1:9/ws/worker?token=t",
    workerArgs: () => [],
    summaryCheckMs: 0,
  });
  await link.connect();
  await manager.restore();
  const waitCap = async (n: number): Promise<Cap[]> => {
    const end = Date.now() + 15_000;
    while (caps.length < n) { if (Date.now() > end) throw new Error(`cap に届かない: ${caps.length}/${n}`); await sleep(20); }
    return caps;
  };
  return {
    manager, link, caps, waitCap, claudeRuns: () => claudeRuns, setLegacy: (v: boolean) => void (legacy = v),
    name: () => serverName,
    restartServer: async (allowed: string[]) => {
      await daemon?.stop();
      await writeConfig(allowed);
      serverPeerId = "srv-id-2";
      await startServer();
    },
    done: async () => { await daemon?.stop(); await rm(dir, { recursive: true, force: true }); },
  };
}

const send = (r: Awaited<ReturnType<typeof rig>>, o: Record<string, unknown> = {}) => r.manager.send({ owner: "pm1", server: r.name(), prompt: "do", ...o } as never);

test("指定なし（今の形）: 新しい項目なしで launch され、Claude の worker の report が cap に 1 回届く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude"] });
  try {
    const res = await send(r) as { sent: boolean };
    assert.equal(res.sent, true);
    const caps = await r.waitCap(1);
    assert.equal(caps[0]!.body.status, "success");
    assert.equal(caps[0]!.body.content, "claude done");
    await sleep(200);
    assert.equal(r.caps.length, 1);
    assert.equal(r.claudeRuns().length, 1);
  } finally { await r.done(); }
});

test("claude + model_id: 新しい形で launch され、Claude の worker が動く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    await send(r, { agent: "claude", model_id: "m1" });
    const caps = await r.waitCap(1);
    assert.deepEqual([caps[0]!.body.status, caps[0]!.body.content], ["success", "claude done"]);
    assert.equal(r.claudeRuns().length, 1);
  } finally { await r.done(); }
});

test("codex + model_id: Codex の worker が動き、その report が cap に届く。Claude は動かない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    await send(r, { agent: "codex", model_id: "m1" });
    const caps = await r.waitCap(1);
    assert.deepEqual([caps[0]!.body.status, caps[0]!.body.content], ["success", "codex done"]);
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("許可していない plugin（agents.allowed に無い）: center が launch を送る前に断る。cap には何も届かない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude"] });
  try {
    await assert.rejects(() => send(r, { agent: "codex", model_id: "m1" }), /codex|not-listed|許可/);
    await sleep(200);
    assert.equal(r.caps.length, 0);
  } finally { await r.done(); }
});

test("未知のモデル: 一覧にある model_id を添えて断る。別のモデルに替えない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    await assert.rejects(() => send(r, { agent: "codex", model_id: "zzz" }), (e: Error) => /model_id "zzz" は無い/.test(e.message) && /m1/.test(e.message));
    await sleep(200);
    assert.equal(r.caps.length, 0);
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("旧い server（protocol 2.4.0・plugins 無し）: 新しい形は断り、指定なしは今のまま届く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], legacy: true });
  try {
    await assert.rejects(() => send(r, { agent: "codex", model_id: "m1" }), /server を更新してから/);
    assert.equal(r.caps.length, 0);
    await send(r);
    const caps = await r.waitCap(1);
    assert.equal(caps[0]!.body.content, "claude done");
  } finally { await r.done(); }
});

test("server の更新で一覧が変わった直後: 古い控え（codex 無し）を使わず聞き直し、新しい server の一覧で通る", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude"] });
  try {
    await assert.rejects(() => send(r, { agent: "codex", model_id: "m1" }));
    assert.equal(r.caps.length, 0);
    await r.restartServer(["claude", "codex"]);
    await send(r, { agent: "codex", model_id: "m1" });
    const caps = await r.waitCap(1);
    assert.equal(caps[0]!.body.content, "codex done");
  } finally { await r.done(); }
});
