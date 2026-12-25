// AP9-12: 本物の Center（remotes・server-link）と本物の Server（daemon）の通し。選択は Center の remote-agents の保存の形（sessions の記録の remoteAgents。agentSelections）。
// 元: AP9-6 項目 2: 実際の center（server-link・remotes）と実際の server（daemon）を、test の中の loopback の broker でつなぐ。
// cap に届く答え（message / report）まで見る。偽物は「broker（の配送）」「Claude の runner」「Codex の app-server（fixture）」だけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createRegistry, type AgentRegistry } from "@agent-hand/bantou-agent-bridge/runtime";
import { ctlPlugin, type PluginStart } from "../../server/test/helpers/ctl-daemon";
import type { InboundMessage } from "@unagents/messenger-client";
import { startDaemon, type DaemonDeps } from "../../server/server/utils/bantou/daemon";
import { createAgentHost } from "../../server/server/utils/bantou/agents";
import { loadConfig } from "../../server/server/utils/bantou/config";
import { CATALOG_FILE } from "../../server/server/utils/bantou/catalog-store";
import { CENTERS_FILE } from "../../server/server/utils/bantou/centers";
import { withFakeClaude } from "../../server/test/helpers/fake-claude";
import { readRemoteAgents } from "../src/remote-agent-record";
import { createRemoteManager, type RemoteRecord } from "../src/remotes";
import { createServerLink, type LinkClient, type LinkInbound, type LinkPeer } from "../src/server-link";
import { createWorkerTracker } from "../src/worker-ws";
import { waitUntil } from "./helpers/wait-until.js";

const FAKE_CODEX = fileURLToPath(new URL("../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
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

/** v2: Center のカタログの revision と、Server の手元のコピーの revision（どちらも codex 1.0.0 を採用）。在れば選択は version 2 で送られる。 */
async function rig(opts: { allowed: string[]; legacy?: boolean; v2?: { center: number; server: number } }) {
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
  if (opts.v2) {
    // 登録済みの Center（名前は center 側の client の名前）と、その Center のカタログのコピー。登録が無いと起動時にコピーが捨てられる
    await writeFile(join(ws, CENTERS_FILE), JSON.stringify({ centers: { "bantou-center-t": { hosts: ["127.0.0.1"], port: 1, token: "t" } } }));
    await writeFile(join(ws, CATALOG_FILE), JSON.stringify({
      catalogId: "c", revision: opts.v2.server, center: "bantou-center-t",
      body: { plugins: [{
        pluginId: "codex", enabled: true, source: { type: "https", url: "https://127.0.0.1:1/versions.json" }, pluginVersion: "1.0.0",
        artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "p.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0",
        execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 },
      }] },
    }));
  }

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
    daemon = await startDaemon(configPath, { machineId: () => "m", serverVersion: "2.6.0", startMcp: stubMcp, createClient: serverClient, agents: host, cpus: () => 4, loadavg1: () => 0, ...(opts.v2 ? { configureKuroco: (() => {}) as never } : {}) });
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
  let reqN = 0;
  const manager = createRemoteManager({
    link,
    store: { load: async () => structuredClone(saved), save: async (x: RemoteRecord[]) => void (saved = structuredClone(x)) },
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => "ws://127.0.0.1:9/ws/worker?token=t",
    workerArgs: () => [],
    agentSelections: () => readRemoteAgents(rawRecord ? rawRecord.value : picked && [{ server: serverName, ...picked }]),
    summaryCheckMs: 0,
    ...(opts.v2 ? { catalog: () => ({ revision: opts.v2!.center, plugins: [{ pluginId: "codex", pluginVersion: "1.0.0", enabled: true }] }), newRequestId: () => `req-${++reqN}`, center: () => ({ hosts: ["127.0.0.1"], port: 1, token: "t" }) } : {}),
  });
  await link.connect();
  await manager.restore();
  picked = undefined; rawRecord = undefined; armed = false; flipped = false; jaiStarts.length = 0;
  const waitCap = async (n: number): Promise<Cap[]> => {
    const end = Date.now() + 15_000;
    while (caps.length < n) { if (Date.now() > end) throw new Error(`cap に届かない: ${caps.length}/${n}`); await sleep(20); }
    return caps;
  };
  return {
    manager, link, caps, waitCap, sentLaunches, jaiStarts, arm: () => void (armed = true),
    rawLaunch: (b: Record<string, unknown>) => inbox.get("server")!({ text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", ...b }), meta: { protocol: "bantou", version: "2.4.0" }, from_id: "center-id", from_name: "bantou-center-old", mode: "pull" } as unknown as InboundMessage), claudeRuns: () => claudeRuns, setLegacy: (v: boolean) => void (legacy = v),
    name: () => serverName, peerId: () => serverPeerId, setAnswer: (m: typeof answerMode) => void (answerMode = m),
    restartServer: async (allowed: string[]) => {
      await daemon?.stop();
      await writeConfig(allowed);
      serverPeerId = "srv-id-2";
      await startServer();
    },
    done: async () => { await daemon?.stop(); await rm(dir, { recursive: true, force: true }); },
  };
}

type R = Awaited<ReturnType<typeof rig>>;
const send = (r: R) => r.manager.send({ owner: "pm1", server: r.name(), prompt: "do" } as never);
const pick = (pluginId: string, modelId: string) => { picked = { pluginId, modelId }; };
const quiet = () => sleep(200);

test("a. 選択なし: 今の形の Claude が動き、report が cap に 1 回。launch に新しい項目が無い", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.deepEqual([caps[0]!.body.status, caps[0]!.body.content], ["success", "claude done"]);
    assert.equal(r.claudeRuns().length, 1);
    assert.equal("agentSelection" in r.sentLaunches[0]!, false);
  } finally { await r.done(); }
});

test("b. Claude を選ぶ: Claude だけが動き、report が 1 回", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    pick("claude", "m1");
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.body.content, "claude done");
    assert.equal(r.claudeRuns().length, 1);
    assert.equal(r.jaiStarts.length, 0);
    assert.deepEqual((r.sentLaunches[0]!.agentSelection as { pluginId: string }).pluginId, "claude");
  } finally { await r.done(); }
});

test("b. Codex を選ぶ: Codex だけが動き、report が 1 回", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    pick("codex", "m1");
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.body.content, "codex done");
    assert.equal(r.claudeRuns().length, 0);
    assert.equal(r.jaiStarts.length, 0);
  } finally { await r.done(); }
});

test("b. JAI（合成）を選ぶ: JAI だけが動き、report が 1 回", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex", "jai"] });
  try {
    pick("jai", "m1");
    await send(r);
    await waitUntil("jai が起動する", () => r.jaiStarts.length > 0, { state: () => ({ jaiStarts: r.jaiStarts.length }) });
    assert.equal(r.jaiStarts.length, 1);
    r.jaiStarts[0]!.finish();
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.body.content, "jai|do");
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("c. 許していないエージェント・知らないモデル: 依頼が 0 通、理由が返る", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude"] });
  try {
    pick("codex", "m1");
    await assert.rejects(() => send(r), /unknown-plugin|codex/);
    pick("claude", "zzz");
    await assert.rejects(() => send(r), /unknown-model|zzz/);
    await quiet();
    assert.equal(r.sentLaunches.length, 0, "launch は 0 通");
    assert.equal(r.caps.length, 0);
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("d. 旧い Server（2.4.0 の fixture）: 選択ありは 0 通、選択なしは今のまま届く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], legacy: true });
  try {
    pick("codex", "m1");
    await assert.rejects(() => send(r), /unsupported-server|旧い/);
    assert.equal(r.sentLaunches.length, 0);
    picked = undefined;
    await send(r);
    const caps = await r.waitCap(1);
    assert.equal(caps[0]!.body.content, "claude done");
    assert.equal(r.sentLaunches.length, 1);
  } finally { await r.done(); }
});

test("e. 照合の直後に Server の能力が替わる: Server の側で断り、失敗の知らせが 1 回、Claude は動かない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    pick("codex", "m1");
    r.arm(); // Center の照合（server-info）の答えの直後から、Server は codex を断る
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1, "失敗の知らせは 1 回");
    assert.equal(caps[0]!.body.status, "failed");
    assert.equal(r.claudeRuns().length, 0, "Claude に替えない");
    assert.equal(r.sentLaunches.length, 1);
  } finally { await r.done(); }
});

test("f. 旧い Center（2.4.0 の形の依頼）: 新しい Server で今の形の Claude が動く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    r.rawLaunch({ "parent-id": "cap-old", prompt: "do", ws: "ws://127.0.0.1:9/ws/worker?token=t", model: "sonnet" });
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.to, "cap-old");
    assert.equal(caps[0]!.body.content, "claude done");
    assert.equal(r.claudeRuns().length, 1);
  } finally { await r.done(); }
});

// ---- AP9-13: 旧い remotes-plugin.test.ts の「能力の形が崩れた」「答えない」「入れ替わる」「古い控え」を、本物の Server との通しで ----
test("g. 能力の形が崩れた Server: 非対応として断る。launch は 0 通・Claude に替えない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    r.setAnswer("malformed");
    pick("claude", "m1");
    await assert.rejects(() => send(r), /unsupported-server|旧い/);
    await quiet();
    assert.equal(r.sentLaunches.length, 0);
    assert.equal(r.caps.length, 0);
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("h. 答えない Server: 時間切れで断る。launch は 0 通", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    r.setAnswer("silent");
    pick("codex", "m1");
    await assert.rejects(() => send(r), /unreachable|答えが無い|時間切れ/);
    assert.equal(r.sentLaunches.length, 0);
    assert.equal(r.claudeRuns().length, 0);
  } finally { await r.done(); }
});

test("i. 古い控えを使わない: 1 度届いた後に Server が答えなくなったら、控えの能力では送らない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    pick("codex", "m1");
    await send(r);
    await r.waitCap(1);
    await quiet();
    assert.equal(r.sentLaunches.length, 1);
    r.setAnswer("silent");
    await assert.rejects(() => send(r), /unreachable|答えが無い|時間切れ/);
    assert.equal(r.sentLaunches.length, 1, "2 通目は送らない");
  } finally { await r.done(); }
});

test("j. 照合の間に相手が別の peer（旧い版）に入れ替わる: 聞いていない相手の答えは受けず「不達」、もう一度送れば新しい相手を照らして断る。前の能力の控えでは送らない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    pick("codex", "m1");
    await send(r);
    await r.waitCap(1);
    await quiet();
    r.setAnswer("swapped");
    await assert.rejects(() => send(r), /^RemoteAgentRefusal: \[unreachable\]/);
    assert.equal(r.sentLaunches.length, 1, "入れ替わった後は送らない");
    await assert.rejects(() => send(r), /^RemoteAgentRefusal: \[unsupported-server\]/);
    assert.equal(r.sentLaunches.length, 1, "新しい相手にも、照らせなければ送らない");
  } finally { await r.done(); }
});

// ---- AP43-11: server を登録の id で指した起動（D74・D79）と、読めない記録（D75） ----
for (const [what, plugin, content] of [["Codex", "codex", "codex done"], ["Claude", "claude", "claude done"]] as const) {
  test(`k. server を登録の id で指す（${what} を選択）: 選択が Server に届き、選んだエージェントだけが動く。同じ id で止めると控えが残らない`, { timeout: 60_000 }, async () => {
    const r = await rig({ allowed: ["claude", "codex"] });
    try {
      pick(plugin, "m1");
      const id = r.peerId();
      assert.notEqual(id, r.name());
      const sent = await r.manager.send({ owner: "pm1", server: id, prompt: "do" });
      assert.equal(sent.server, r.name(), "返り値は登録の名前");
      const caps = await r.waitCap(1);
      await quiet();
      assert.equal(r.caps.length, 1);
      assert.equal(caps[0]!.body.content, content);
      assert.equal(r.claudeRuns().length, plugin === "claude" ? 1 : 0, "黙って Claude に替えない");
      assert.deepEqual(r.sentLaunches.map((l) => l.agentSelection), [{ version: 1, pluginId: plugin, modelId: "m1" }]);
      // Server が起動し直して登録の id が替わっても、起動に使った id で止められる
      await r.restartServer(["claude", "codex"]);
      assert.notEqual(r.peerId(), id);
      const stopped = await r.manager.stop({ owner: "pm1", server: id });
      assert.deepEqual([stopped.server, stopped.sent, stopped.forgotten], [r.name(), true, true]);
      assert.deepEqual(r.manager.list(), []);
    } finally { await r.done(); }
  });
}

test("l. 読めない記録: 名前・id のどちらで指しても launch は 0 通で、理由が返る。記録を消せば今の形の Claude が届く", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"] });
  try {
    const one = { server: r.name(), pluginId: "codex", modelId: "m1" };
    for (const value of [null, "codex", { [r.name()]: "codex" }, [{ pluginId: "codex", modelId: "m1" }], [{ ...one, pluginId: 5 }], [one, { ...one, pluginId: "claude" }]]) {
      rawRecord = { value };
      for (const server of [r.name(), r.peerId()]) {
        await assert.rejects(r.manager.send({ owner: "pm1", server, prompt: "do" }), /\[unreadable\] .*黙って Claude を起動しない/, JSON.stringify(value));
      }
    }
    await quiet();
    assert.deepEqual([r.sentLaunches.length, r.caps.length, r.claudeRuns().length], [0, 0, 0]);
    assert.deepEqual(r.manager.list(), []);
    rawRecord = undefined;
    await send(r);
    const caps = await r.waitCap(1);
    assert.equal(caps[0]!.body.content, "claude done");
    assert.equal("agentSelection" in r.sentLaunches[0]!, false);
  } finally { await r.done(); }
});

test("m. version 2（採用版の指定）: Center と Server の採用版・revision が合えば Codex だけが動き、launch に採用版・catalogRevision・requestId が載る", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], v2: { center: 3, server: 3 } });
  try {
    pick("codex", "m1");
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.body.content, "codex done");
    assert.equal("request-id" in caps[0]!.body, false);
    assert.equal(r.claudeRuns().length, 0);
    assert.equal(r.jaiStarts.length, 0);
    assert.deepEqual(r.sentLaunches[0]!.agentSelection, { version: 2, pluginId: "codex", modelId: "m1", pluginVersion: "1.0.0", catalogRevision: 3 });
    assert.equal(r.sentLaunches[0]!.requestId, "req-1");
  } finally { await r.done(); }
});

test("n. version 2 で revision が合わない: Server が断り、failed の report が 1 回（request-id と refusal-reason = revision-unmatched）。どのエージェントも動かない", { timeout: 60_000 }, async () => {
  const r = await rig({ allowed: ["claude", "codex"], v2: { center: 4, server: 3 } });
  try {
    pick("codex", "m1");
    await send(r);
    const caps = await r.waitCap(1);
    await quiet();
    assert.equal(r.caps.length, 1);
    assert.equal(caps[0]!.body.status, "failed");
    assert.equal(caps[0]!.body["request-id"], "req-1");
    assert.equal(caps[0]!.body["refusal-reason"], "revision-unmatched");
    assert.match(String(caps[0]!.body.content), /worker を起こさなかった/);
    assert.equal(r.claudeRuns().length, 0);
    assert.equal(r.jaiStarts.length, 0);
    assert.equal((r.sentLaunches[0]!.agentSelection as { catalogRevision: number }).catalogRevision, 4);
  } finally { await r.done(); }
});
