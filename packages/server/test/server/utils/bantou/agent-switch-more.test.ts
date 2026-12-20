import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBuiltinRegistry } from "@agent-hand/bantou-agent-bridge/plugins";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import type { CapMessage, CapReport } from "../../../../server/utils/bantou/result";
import { dropStateStore, stateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob, resumeInput, type WorkerDeps, type WorkerRunInput } from "../../../../server/utils/bantou/worker";
const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });

const FAKE = fileURLToPath(new URL("../../../../../agent-bridge/test/plugins/codex/fixtures/fake-codex-worker.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] };
const OK_TEXT = JSON.stringify({ lastType: "report", status: "success", content: "できた" });

async function rig(allowed: string[], opts: { claudePath?: string; catalogs?: typeof catalog } = {}) {
  const ws = await mkdtemp(join(tmpdir(), "bantou-switch2-test-"));
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude: opts.claudePath ?? "/nonexistent/claude", maxParallel: 2, env: { FAKE_MODE: "ok", FAKE_TEXT: OK_TEXT } },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed },
  };
  const registry = createBuiltinRegistry({ claude: { findExecutable: async () => (opts.claudePath ?? null) }, codex: { codexPath: process.execPath, prefixArgs: [FAKE], rpcTimeoutMs: 3000 }, catalogs: { codex: opts.catalogs ?? catalog } });
  const host = createAgentHost({ config, log: () => {}, registry });
  await host.start();
  const sent: Array<CapMessage | CapReport> = [];
  const deps: WorkerDeps = {
    config, agents: host,
    mcpUrl: () => "http://127.0.0.1:1/mcp",
    sendToCap: async (_to, b) => { sent.push(b); },
    makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }),
    log: () => {},
  };
  const input = (over: Partial<WorkerRunInput> = {}): WorkerRunInput => ({
    workerId: "w-sw2", dir: join(ws, "cap-main", "w-sw2"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c",
    mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go", ...over,
  });
  const run = async (i: WorkerRunInput, kind: "launch" | "reply" = "launch") => { await new Promise<void>((r) => void createWorkerJob(deps, i, kind, r).start()); };
  return { ws, sent, input, run, config, host, done: async () => { host.stop(); dropStateStore(ws); await rm(ws, { recursive: true, force: true }); } };
}

test("許可リストを外した後の reply: worker を起こさず、理由つきの failed を 1 回だけ返す", async () => {
  const r = await rig(["claude", "codex"]);
  try {
    await r.run(r.input({ agentSelection: sel("codex", "m1") }));
    assert.equal(r.sent.length, 1);
    // codex を許可から外した server を真似る（同じ workspace・同じ state）
    dropStateStore(r.ws);
    const r2 = await (async () => { const x = await rig(["claude"]); return x; })();
    try {
      const hit = (await stateStore(r.ws).findByWorkerId("w-sw2"))!;
      await r2.run(resumeInput(hit, "答え"), "reply");
      assert.equal(r2.sent.length, 1);
      assert.equal(r2.sent[0]!.status, "failed");
      assert.match((r2.sent[0] as CapReport).content, /許可していない/);
    } finally { await r2.done(); }
  } finally { await r.done(); }
});

test("保存した plugin が使えなくなった後の reply: 起こさず failed を 1 回だけ。保存した model が catalog から消えていても、保存した値で再開する", async () => {
  const r = await rig(["claude", "codex"]);
  try {
    await r.run(r.input({ agentSelection: sel("codex", "m1") }));
    const hit = (await stateStore(r.ws).findByWorkerId("w-sw2"))!;
    // catalog から m1 が消えた: reply は model を引き直さない（保存した値 m1-value のまま）
    const gone = { ...catalog, recommendedModelId: "m2", models: [{ id: "m2", label: "M2", value: "m2-value" }] };
    const r2 = await rig(["claude", "codex"], { catalogs: gone });
    try {
      await r2.run(resumeInput(hit, "答え"), "reply");
      assert.equal(r2.sent.length, 1);
      assert.equal(r2.sent[0]!.status, "success");
    } finally { await r2.done(); }
    // plugin が使えない（未知）: failed 1 回
    const bad = { ...hit, state: { ...hit.state, agent_selection: sel("gone-plugin", "m1") } };
    const r3 = await rig(["claude", "codex"]);
    try {
      await r3.run(resumeInput(bad, "答え"), "reply");
      assert.equal(r3.sent.length, 1);
      assert.equal(r3.sent[0]!.status, "failed");
    } finally { await r3.done(); }
  } finally { await r.done(); }
});

test("偽の claude を registry 経由で通した run: worker mode の start で終端 1 回、構造化の結果が取れる", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-fakeclaude-"));
  const bin = join(dir, "claude");
  const result = { type: "result", subtype: "success", is_error: false, result: "x", session_id: "sess-1", structured_output: { lastType: "report", status: "success", content: "claude でできた" } };
  await writeFile(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.0.0 (Claude Code)"; exit 0; fi\necho '${JSON.stringify(result)}'\n`);
  await chmod(bin, 0o755);
  const r = await rig(["claude"], { claudePath: bin });
  try {
    const inst = r.host.registry.create("claude", r.host.deps);
    const h = inst.start({ mode: "worker", cwd: dir, profileRef: "default", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, outputSchema: { type: "object" }, input: { text: "go" } } as never, new AbortController().signal);
    const ends: unknown[] = [];
    for await (const ev of h.events) if (ev.kind === "run_end") ends.push(ev.result);
    await h.close();
    assert.equal(ends.length, 1);
    const e = ends[0] as { outcome: string; structuredOutput: unknown; providerSessionId: string };
    assert.equal(e.outcome, "ok", JSON.stringify(ends[0]));
    assert.deepEqual(e.structuredOutput, result.structured_output);
    assert.equal(e.providerSessionId, "sess-1");
  } finally { await r.done(); await rm(dir, { recursive: true, force: true }); }
});

test("Codex の worker の permissionPolicy.allowedTools には、Claude の worker と同じ Server の接続（mcp__bantou__* と extraMcp・openspec）を渡す", async () => {
  const { createRegistry } = await import("@agent-hand/bantou-agent-bridge/runtime");
  const seen: Record<string, string[]> = {};
  const mk = (id: string) => ({
    manifest: { schemaVersion: 1 as const, id, label: id, transport: "cli" as const, capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false }, catalog: { schemaVersion: 1 as const, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1" }] } },
    create: () => ({
      probe: async () => ({ available: true as const }),
      start: (req: { permissionPolicy: { allowedTools?: string[] } }) => { seen[id] = req.permissionPolicy.allowedTools ?? []; return { capabilities: { interrupt: true, setModel: false as const, setPermissionMode: false as const, steer: false, images: false, contextUsage: false, resume: false }, events: (async function* () { yield { kind: "run_end" as const, result: { outcome: "error" as const, error: { code: "crashed" as const, message: "x" } } }; })(), send: async () => ({ accepted: false as const, code: "crashed" as const, reason: "worker は発言を受けない" }), interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, close: async () => {} }; },
    }),
  });
  const r = await rig(["claude", "codex"]);
  try {
    r.config.extraMcp = { fetch: { command: "npx", args: ["-y", "some-mcp"], env: {}, targets: ["worker"] } };
    const host = createAgentHost({ config: r.config, log: () => {}, registry: createRegistry([mk("claude"), mk("codex")]) });
    await host.start();
    const deps: WorkerDeps = { config: r.config, agents: host, mcpUrl: () => "http://127.0.0.1:1/mcp", sendToCap: async () => {}, makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }), log: () => {} };
    await new Promise<void>((res) => void createWorkerJob(deps, r.input({ agentSelection: sel("claude", "m1"), workerId: "w-a1", dir: join(r.ws, "cap-main", "w-a1") }), "launch", res).start());
    await new Promise<void>((res) => void createWorkerJob(deps, r.input({ agentSelection: sel("codex", "m1"), workerId: "w-a2", dir: join(r.ws, "cap-main", "w-a2") }), "launch", res).start());
    host.stop();
    // Codex の plugin は server 単位（mcp__<server>）しか受けない。許す server は Claude と同じ
    assert.deepEqual(seen.codex, ["mcp__bantou", "mcp__fetch"]);
    assert.ok((seen.claude ?? []).includes("mcp__bantou__bash") && (seen.claude ?? []).includes("mcp__fetch"));
  } finally { await r.done(); }
});
