// AP9-12: probe の取り直しと server-info の能力。時計を差し替え、待ち時間に頼らない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin, type ProbeResult } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost, PROBE_INTERVAL_MS } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";

const cfg = (allowed: string[]): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2 }, update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed },
});
const plugin = (id: string, probe: () => Promise<ProbeResult>): AgentPlugin => ({
  manifest: {
    schemaVersion: 1, id, label: id, transport: "cli",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] },
  },
  create: () => ({ probe, start: () => { throw new Error("not used"); } }) as never,
});
const ids = (h: ReturnType<typeof createAgentHost>): string[] => h.workerCapabilities().agents.map((a) => a.pluginId);
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

test("起動時の probe が遅い間: 「使える」と言わず、server-info の答えは止まらない。済めば載る", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let t = 0;
  const host = createAgentHost({ config: cfg(["jai"]), log: () => {}, now: () => t, registry: createRegistry([plugin("jai", async () => { await gate; return { available: true }; })]) });
  const started = host.start(); // 15 秒の上限で返るが、test は gate で先に進める
  await tick();
  assert.deepEqual(ids(host), [], "probe 中は載せない");
  assert.equal(host.check("jai", "m1", { requireModel: true }).ok, false);
  assert.deepEqual(host.workerCapabilities(), { launchSchemaVersion: 1, launchSchemaVersions: [1, 2], agents: [] }, "答えは同期で返る");
  release();
  await started;
  assert.deepEqual(ids(host), ["jai"]);
  host.stop();
});

test("取り直し間隔の 2 倍を過ぎた古い答えは載せない", async () => {
  let t = 1000;
  const host = createAgentHost({ config: cfg(["jai"]), log: () => {}, now: () => t, registry: createRegistry([plugin("jai", async () => ({ available: true }))]) });
  await host.start();
  assert.deepEqual(ids(host), ["jai"]);
  t += 2 * PROBE_INTERVAL_MS;
  assert.deepEqual(ids(host), ["jai"], "ちょうど 2 倍まではまだ載る");
  t += 1;
  assert.deepEqual(ids(host), [], "2 倍を過ぎたら載せない");
  const c = host.check("jai", "m1", { requireModel: true });
  assert.equal(c.ok, false);
  host.stop();
});

test("probe が失敗した後に直ると載る（間隔 timer の代わりに interval を差し替えて取り直す）", async () => {
  let mode: "throw" | "ng" | "ok" = "throw";
  let t = 0;
  const host = createAgentHost({
    config: cfg(["jai"]), log: () => {}, now: () => t, intervalMs: 20,
    registry: createRegistry([plugin("jai", async () => {
      if (mode === "throw") throw new Error("boom /secret/path");
      if (mode === "ng") return { available: false, code: "auth_missing", reason: "token abc" };
      return { available: true };
    })]),
  });
  await host.start();
  assert.deepEqual(ids(host), []);
  mode = "ng";
  await waitFor(async () => host.check("jai", "m1", { requireModel: true }).ok === false && (host.check("jai", "m1", { requireModel: true }) as { code: string }).code === "auth_missing");
  assert.deepEqual(ids(host), []);
  mode = "ok";
  await waitFor(async () => ids(host).length === 1);
  assert.deepEqual(ids(host), ["jai"]);
  host.stop();
});

async function waitFor(f: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error("待ちが切れた");
}

test("agents.allowed: 許可していない plugin は probe もされず載らず、理由は not_allowed。変えた設定の host は変えた通りに載せる", async () => {
  const probed: string[] = [];
  const mk = (allowed: string[]) => createAgentHost({ config: cfg(allowed), log: () => {}, registry: createRegistry(["claude", "codex", "jai"].map((id) => plugin(id, async () => { probed.push(id); return { available: true }; }))) });
  const a = mk(["claude"]);
  await a.start();
  assert.deepEqual(ids(a), ["claude"]);
  assert.deepEqual([...new Set(probed)], ["claude"], "許可していない物は probe しない");
  assert.equal((a.check("codex", "m1", { requireModel: true }) as { code: string }).code, "not_allowed");
  a.stop();
  const b = mk(["claude", "jai"]);
  await b.start();
  assert.deepEqual(ids(b), ["claude", "jai"]);
  assert.equal((b.check("nope", "m1", { requireModel: true }) as { code: string }).code, "unknown");
  b.stop();
});

test("能力の中身に、認証の値・path・理由の文・SDK の文が出ない（目印を入れて見る）", async () => {
  const MARK = ["SECRET-TOKEN-xyz", "/home/secret/path", "REASON-TEXT-ZZZ", "SDK-STACK-QQQ"];
  const logs: string[] = [];
  const host = createAgentHost({
    config: cfg(["claude", "codex", "jai"]), log: (m) => logs.push(m), now: () => 0,
    registry: createRegistry([
      plugin("claude", async () => ({ available: false, code: "auth_missing", reason: `${MARK[0]} ${MARK[2]}` })),
      plugin("codex", async () => { throw new Error(`${MARK[3]} ${MARK[1]}`); }),
      plugin("jai", async () => ({ available: true, version: `v ${MARK[1]}` })),
    ]),
  });
  await host.start();
  const caps = JSON.stringify(host.workerCapabilities());
  for (const m of MARK) assert.equal(caps.includes(m), false, `能力に ${m} が出ない`);
  assert.deepEqual(ids(host), ["jai"]);
  for (const id of ["claude", "codex"]) {
    const c = host.check(id, "m1", { requireModel: true });
    assert.equal(c.ok, false);
    for (const m of MARK) assert.equal(JSON.stringify(c).includes(m), false, `断りの理由に ${m} が出ない`);
  }
  host.stop();
});
