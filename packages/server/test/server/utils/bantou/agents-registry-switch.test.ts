// registry の切替（合成の plugin だけ。実の SDK・生成物は使わない）: 捨てる答えは変わった id だけ、増えた id は allowed と probe の両方が要る、消えた id は断る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin, type ProbeResult } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";

const cfg = (allowed: string[]): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2 }, update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed },
});
const plugin = (id: string, probe: () => Promise<ProbeResult>, model = "m1"): AgentPlugin => ({
  manifest: {
    schemaVersion: 1, id, label: id, transport: "cli",
    capabilities: { interactive: false, worker: true, resume: true, interrupt: true, approval: false, usage: false },
    catalog: { schemaVersion: 1, recommendedModelId: model, models: [{ id: model, label: model, value: model }] },
  },
  create: () => ({ probe, start: () => { throw new Error("not used"); } }) as never,
});
const ok = async (): Promise<ProbeResult> => ({ available: true });
const ids = (h: ReturnType<typeof createAgentHost>): string[] => h.workerCapabilities().agents.map((a) => a.pluginId);
const code = (h: ReturnType<typeof createAgentHost>, id: string, model = "m1"): string => {
  const c = h.check(id, model, { requireModel: true });
  return c.ok ? "ok" : c.code;
};
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
async function waitFor(f: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error("待ちが切れた");
}

test("切替: 消えた id は断り、変わらない id の答えは残る（切替の直後も使える）", async () => {
  const host = createAgentHost({ config: cfg(["keep", "gone"]), log: () => {}, registry: createRegistry([plugin("keep", ok), plugin("gone", ok)]) });
  await host.start();
  assert.deepEqual(ids(host), ["gone", "keep"]);
  const next = createRegistry([plugin("keep", ok)]);
  const r = host.switchRegistry(next);
  assert.deepEqual(r, { added: [], removed: ["gone"], changed: [] });
  assert.equal(host.registry, next, "worker が使う registry も新しい物になる");
  assert.equal(code(host, "keep"), "ok", "変わらない id は待たずに使える");
  assert.notEqual(code(host, "gone"), "ok");
  console.log(`# gone_code=${code(host, "gone")}`);
  assert.deepEqual(ids(host), ["keep"]);
  assert.throws(() => host.registry.create("gone", host.deps), /unknown agent/);
  host.stop();
});

test("切替: 増えた id は probe が済むまで断り、allowed に無い id は probe もしない", async () => {
  const probed: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const host = createAgentHost({ config: cfg(["keep", "fresh"]), log: () => {}, registry: createRegistry([plugin("keep", ok)]) });
  await host.start();
  const r = host.switchRegistry(createRegistry([
    plugin("keep", ok),
    plugin("fresh", async () => { probed.push("fresh"); await gate; return { available: true }; }),
    plugin("extra", async () => { probed.push("extra"); return { available: true }; }),
  ]));
  assert.deepEqual(r, { added: ["extra", "fresh"], removed: [], changed: [] });
  assert.notEqual(code(host, "fresh"), "ok", "registry に在るだけでは使えない");
  console.log(`# fresh_code_before_probe=${code(host, "fresh")}`);
  assert.equal(code(host, "extra"), "not_allowed");
  await tick();
  assert.notEqual(code(host, "fresh"), "ok");
  release();
  await waitFor(() => code(host, "fresh") === "ok");
  assert.deepEqual(ids(host), ["fresh", "keep"]);
  assert.equal(code(host, "extra"), "not_allowed");
  assert.equal(probed.includes("extra"), false, "許可していない物は probe しない");
  host.stop();
});

test("切替: 変わった id（manifest が違う・明示の指定）は答えを捨てて新しい plugin で取り直す。前の model は断る", async () => {
  let mode: "ok" | "ng" = "ok";
  const host = createAgentHost({ config: cfg(["a", "b"]), log: () => {}, registry: createRegistry([plugin("a", ok), plugin("b", ok)]) });
  await host.start();
  // a は manifest が変わる。b は manifest が同じで、中身だけ変わった物として明示で渡す
  const r = host.switchRegistry(createRegistry([
    plugin("a", ok, "m2"),
    plugin("b", async () => (mode === "ok" ? { available: true } : { available: false, code: "auth_missing", reason: "x" })),
  ]), { changed: ["b"] });
  assert.deepEqual(r, { added: [], removed: [], changed: ["a", "b"] });
  assert.notEqual(code(host, "a", "m2"), "ok");
  assert.notEqual(code(host, "b"), "ok");
  await waitFor(() => code(host, "a", "m2") === "ok" && code(host, "b") === "ok");
  assert.notEqual(code(host, "a", "m1"), "ok", "前の model は断る");
  console.log(`# old_model_code=${code(host, "a", "m1")}`);
  // 明示の指定が無く manifest も同じなら、答えは捨てない
  mode = "ng";
  const same = host.switchRegistry(createRegistry([plugin("a", ok, "m2"), plugin("b", ok)]));
  assert.deepEqual(same, { added: [], removed: [], changed: [] });
  assert.equal(code(host, "b"), "ok");
  host.stop();
});

test("切替の前に始めた probe の答えは、切替で捨てた id には書かない。前に作った instance はそのまま動く", async () => {
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((r) => { releaseOld = r; });
  let releaseNew!: () => void;
  const newGate = new Promise<void>((r) => { releaseNew = r; });
  const oldReg = createRegistry([plugin("a", async () => { await oldGate; return { available: false, code: "auth_missing", reason: "old" }; })]);
  const host = createAgentHost({ config: cfg(["a"]), log: () => {}, registry: oldReg });
  const held = host.registry.create("a", host.deps); // 切替の前に取った instance（走行中の job が持つ物の代わり）
  const started = host.start();
  await tick();
  host.switchRegistry(createRegistry([plugin("a", async () => { await newGate; return { available: true }; })]), { changed: ["a"] });
  releaseOld();
  await tick();
  await tick();
  assert.notEqual(code(host, "a"), "auth_missing", "前の plugin の答えは載らない");
  assert.notEqual(code(host, "a"), "ok");
  releaseNew();
  await started;
  await waitFor(() => code(host, "a") === "ok");
  releaseOld();
  const p = await held.probe({ platform: process.platform, env: {} });
  assert.equal(p.available, false, "前の instance は前の plugin のまま答える");
  host.stop();
});
