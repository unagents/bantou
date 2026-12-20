import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { dropStateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob } from "../../../../server/utils/bantou/worker";
const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });

const FAKE = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("中止（Codex）: 動いている worker を止めると app-server と孫が残らず、結果は cap へ送らない", async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-abort-test-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), maxParallel: 2, env: { FAKE_MODE: "grandchild", FAKE_PIDFILE: join(ws, "head.pid"), FAKE_GCFILE: join(ws, "gc.pid") } },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed: ["codex"] },
  };
  const host = createAgentHost({ config, log: () => {}, registry: createBuiltinRegistry({ codex: { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 3000 }, catalogs: { codex: catalog } }) });
  await host.start();
  const sent: unknown[] = [];
  try {
    const job = createWorkerJob({ config, agents: host, mcpUrl: () => "http://127.0.0.1:1/mcp", sendToCap: async (_t, b) => { sent.push(b); }, makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }), log: () => {} },
      { workerId: "w-ab1", dir: join(ws, "cap-main", "w-ab1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go", agentSelection: sel("codex", "m1") }, "launch");
    const done = job.start();
    let head = 0, gc = 0;
    for (let i = 0; i < 100 && (head === 0 || gc === 0); i++) {
      await sleep(50);
      try { head = Number(await readFile(join(ws, "head.pid"), "utf8")); gc = Number(await readFile(join(ws, "gc.pid"), "utf8")); } catch { /* まだ */ }
    }
    assert.ok(head > 0 && gc > 0 && alive(head) && alive(gc));
    await sleep(300);
    job.abort();
    await done;
    await sleep(300);
    assert.equal(alive(head), false, "app-server が残らない");
    assert.equal(alive(gc), false, "孫が残らない");
    assert.equal(sent.length, 0, "止めた worker の結果は送らない");
  } finally {
    host.stop();
    dropStateStore(ws);
    await rm(ws, { recursive: true, force: true });
  }
});
