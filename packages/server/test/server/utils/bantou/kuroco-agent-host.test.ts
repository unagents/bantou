// #85: createAgentHost へ Kuroco の配置済みエージェントを重ねる結線と、予約 id・時間切れ。
// SDK は偽（singleton の kuroco は触らない。通信・配置・実 plugin の実行はしない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, type AgentPlugin } from "@agent-hand/bantou-agent-bridge/runtime";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { kurocoAgentPlugin } from "../../../../server/utils/bantou/kuroco-agent";

type Info = { models: { key: string; value: string }[]; defaultModel: string };
const INFO: Info = { models: [{ key: "sonnet", value: "v-sonnet" }, { key: "opus", value: "v-opus" }], defaultModel: "sonnet" };
type FakeModel = { query(input: unknown): AsyncIterable<unknown>; abort(): Promise<void> };
const okModel = (): FakeModel => ({
  query: async function* () { yield { kind: "result", type: "success", sessionId: "ks-1", finalText: "done" }; },
  abort: async () => {},
});
function fakeSdk(agents: Record<string, Info>, make: () => FakeModel = okModel) {
  const calls: { name: string; options: Record<string, unknown> }[] = [];
  const sdk = {
    agents,
    async createAgent(name: string, options: Record<string, unknown>) {
      calls.push({ name, options });
      return Object.fromEntries((agents[name]?.models ?? []).map((m) => [m.key, () => make()]));
    },
  };
  return { sdk: sdk as never, calls };
}
const cfg = (allowed: string[]): Config => ({
  workspace: "", broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" }, mcp: { port: 0, bind: "127.0.0.1" },
  session: { ...structuredClone(DEFAULT_SESSION), claude: "/nonexistent/claude", maxParallel: 2, env: {} },
  update: { ...DEFAULT_UPDATE }, extraMcp: {}, agents: { allowed },
}) as never;
const NO_BUILTIN = { jaiSessionEntry: null, builtin: { include: { claude: false, codex: false } } } as const;
const mkHost = async (allowed: string[], over: Record<string, unknown>, logs: string[] = []) => {
  const h = createAgentHost({ config: cfg(allowed), log: (m: string) => logs.push(m), ...NO_BUILTIN, ...over } as never);
  await h.start();
  h.stop();
  return h;
};
const req = (over: Record<string, unknown> = {}) => ({ mode: "worker", cwd: process.cwd(), profileRef: "p", modelValue: "v-sonnet", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, closeGraceMs: 500, ...over }) as never;
async function collect(h: { events: AsyncIterable<{ kind: string }> }): Promise<{ kind: string; result?: Record<string, any> }[]> {
  const out: { kind: string }[] = [];
  for await (const e of h.events) out.push(e);
  return out;
}

test("createAgentHost: kurocoSdk の配置済みエージェントが載り、許可された物だけ check・能力の通知・起動まで通る", async () => {
  const f = fakeSdk({ kagent: INFO });
  const h = await mkHost(["kagent"], { kurocoSdk: f.sdk });
  assert.deepEqual(h.registry.ids(), ["kagent"]);
  assert.deepEqual(h.check("kagent", "sonnet", { requireModel: true }), { ok: true, pluginId: "kagent", modelId: "sonnet", modelValue: "v-sonnet" });
  assert.equal(h.check("kagent", undefined, { requireModel: true }).ok, false, "model の省略は既定の model にならない");
  assert.equal((h.check("kagent", "haiku", { requireModel: true }) as { code?: string }).code, "model_unknown");
  const cap = h.workerCapabilities().agents.find((a) => a.pluginId === "kagent");
  assert.deepEqual(cap?.models.map((m) => m.modelId), ["sonnet", "opus"]);
  const evs = await collect(h.registry.create("kagent", h.deps).start(req(), new AbortController().signal) as never);
  assert.equal(evs.at(-1)?.kind, "run_end");
  assert.equal(evs.at(-1)?.result?.outcome, "ok");
  assert.equal(evs.at(-1)?.result?.providerSessionId, "ks-1");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]?.name, "kagent");
  assert.equal(f.calls[0]?.options.cwd, process.cwd());
});

test("createAgentHost: 許可していない Kuroco のエージェントは not_allowed。kurocoSdk: null は載せない。registry を渡した時は重ねない", async () => {
  const f = fakeSdk({ kagent: INFO });
  const notAllowed = await mkHost(["claude"], { kurocoSdk: f.sdk });
  assert.equal((notAllowed.check("kagent", "sonnet", { requireModel: true }) as { code?: string }).code, "not_allowed");
  assert.equal(notAllowed.workerCapabilities().agents.length, 0);
  const off = await mkHost(["kagent"], { kurocoSdk: null });
  assert.deepEqual(off.registry.ids(), []);
  assert.equal((off.check("kagent", "sonnet", { requireModel: true }) as { code?: string }).code, "unknown");
  const x: AgentPlugin = {
    manifest: { schemaVersion: 1, id: "x", label: "X", transport: "cli", capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true }, catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] } } as never,
    create: () => ({ probe: async () => ({ available: true }), start: () => { throw new Error("呼ばない"); } }) as never,
  };
  const given = await mkHost(["x", "kagent"], { kurocoSdk: f.sdk, registry: createRegistry([x]) });
  assert.deepEqual(given.registry.ids(), ["x"]);
  assert.equal(f.calls.length, 0);
});

test("予約 id: claude・codex は、組み込みに載っていない構成でも Kuroco の同じ名前の物で埋めない。jai は配置済みなら Kuroco の物を載せる（#135）", async () => {
  const logs: string[] = [];
  const f = fakeSdk({ claude: INFO, codex: INFO, jai: INFO, kagent: INFO });
  const h = await mkHost(["claude", "codex", "jai", "kagent"], { kurocoSdk: f.sdk }, logs);
  assert.deepEqual(h.registry.ids(), ["jai", "kagent"]);
  for (const id of ["claude", "codex"]) {
    assert.equal((h.check(id, "sonnet", { requireModel: true }) as { code?: string }).code, "unknown", id);
    assert.ok(logs.some((m) => m.includes(`kuroco: ${id} は`)), `${id} を載せない事を残す`);
  }
  assert.equal(logs.some((m) => m.includes("kuroco: jai は")), false, "jai は載せるので、載せない知らせは出ない");
  assert.deepEqual(h.check("jai", "sonnet", { requireModel: true }), { ok: true, pluginId: "jai", modelId: "sonnet", modelValue: "v-sonnet" });
  assert.deepEqual(h.workerCapabilities().agents.map((a) => a.pluginId), ["jai", "kagent"]);
  assert.equal(f.calls.length, 0);
});

test("jai の選択（#135）: 台帳に jai が在れば Kuroco の Model で動かし、旧い plugin は同じ id では使わない。台帳に無ければ旧い plugin のまま", async () => {
  let legacyStarts = 0;
  const legacy: AgentPlugin = {
    manifest: { schemaVersion: 1, id: "jai", label: "jai-legacy", transport: "cli", capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true }, catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] } } as never,
    create: () => ({ probe: async () => ({ available: true }), start: () => { legacyStarts++; throw new Error("旧い plugin の start は呼ばない"); } }) as never,
  };
  const builtin = { include: { claude: false, codex: false }, jai: legacy };
  // 台帳に jai が在る: id は 1 件だけ、中身は Kuroco の物
  const f = fakeSdk({ jai: INFO });
  const h = await mkHost(["jai"], { kurocoSdk: f.sdk, builtin });
  assert.deepEqual(h.registry.ids(), ["jai"]);
  assert.deepEqual(h.registry.manifests().map((m) => m.id), ["jai"]);
  assert.notEqual(h.registry.manifest("jai").label, "jai-legacy");
  assert.notEqual(h.registry.manifests()[0]?.label, "jai-legacy");
  assert.deepEqual(h.check("jai", "sonnet", { requireModel: true }), { ok: true, pluginId: "jai", modelId: "sonnet", modelValue: "v-sonnet" });
  assert.equal((h.check("jai", "m1", { requireModel: true }) as { code?: string }).code, "model_unknown", "旧い plugin の model は選べない");
  assert.deepEqual(h.workerCapabilities().agents.map((a) => [a.pluginId, a.models.map((m) => m.modelId)]), [["jai", ["sonnet", "opus"]]]);
  const evs = await collect(h.registry.create("jai", h.deps).start(req(), new AbortController().signal) as never);
  assert.equal(evs.at(-1)?.result?.outcome, "ok");
  assert.equal(evs.at(-1)?.result?.providerSessionId, "ks-1");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]?.name, "jai");
  assert.equal(legacyStarts, 0);
  // 台帳に jai が無い: 旧い plugin のまま（Kuroco は呼ばない）
  const g = fakeSdk({ kagent: INFO });
  const h2 = await mkHost(["jai"], { kurocoSdk: g.sdk, builtin });
  assert.deepEqual(h2.registry.ids(), ["jai", "kagent"]);
  assert.equal(h2.registry.manifest("jai").label, "jai-legacy");
  assert.deepEqual(h2.check("jai", "m1", { requireModel: true }), { ok: true, pluginId: "jai", modelId: "m1", modelValue: "m1-value" });
  assert.equal(g.calls.length, 0);
});

test("jai の選択（#135）: 保持された instance でも、台帳に jai が載った・外れた後は、その時の経路で probe・起動する", async () => {
  let legacyStarts = 0;
  const legacy: AgentPlugin = {
    manifest: { schemaVersion: 1, id: "jai", label: "jai-legacy", transport: "cli", capabilities: { interactive: true, worker: true, resume: true, interrupt: true, approval: true, usage: true }, catalog: { schemaVersion: 1, recommendedModelId: "m1", models: [{ id: "m1", label: "M1", value: "m1-value" }] } } as never,
    create: () => ({ probe: async () => ({ available: false, code: "auth_missing", reason: "legacy" }), start: () => { legacyStarts++; throw new Error("legacy-start"); } }) as never,
  };
  const agents: Record<string, Info> = {};
  const f = fakeSdk(agents);
  const h = await mkHost(["jai"], { kurocoSdk: f.sdk, builtin: { include: { claude: false, codex: false }, jai: legacy } });
  const inst = h.registry.create("jai", h.deps);
  const host = { platform: "x", env: {} } as never;
  // 台帳に無い: 旧い plugin
  assert.deepEqual(await inst.probe(host), { available: false, code: "auth_missing", reason: "legacy" });
  // 台帳に載った: 同じ instance が Kuroco の物で probe・起動する
  agents.jai = INFO;
  assert.equal((await inst.probe(host)).available, true);
  const evs = await collect(inst.start(req(), new AbortController().signal) as never);
  assert.equal(evs.at(-1)?.result?.providerSessionId, "ks-1");
  assert.equal(f.calls.length, 1);
  assert.equal(legacyStarts, 0);
  // 台帳から外れた: 旧い plugin へ戻る（Kuroco は呼ばない）
  delete agents.jai;
  assert.deepEqual(await inst.probe(host), { available: false, code: "auth_missing", reason: "legacy" });
  assert.throws(() => inst.start(req(), new AbortController().signal), /legacy-start/);
  assert.equal(legacyStarts, 1);
  assert.equal(f.calls.length, 1);
});

test("時間切れ: timeoutMs を過ぎたら timed_out の error で終え、Model.abort で止める。間に合えば timer は効かない", async () => {
  let aborts = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const slow = fakeSdk({ kagent: INFO }, () => ({
    query: async function* () { await gate; yield { kind: "result", type: "aborted", sessionId: "ks-t" }; },
    abort: async () => { aborts++; release(); },
  }));
  const deps = { approval: async () => ({ decision: "deny", reason: "x" }) } as never;
  const evs = await collect(kurocoAgentPlugin("kagent", INFO as never, slow.sdk).create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal) as never);
  const end = evs.at(-1)?.result;
  assert.equal(end?.outcome, "error");
  assert.equal(end?.error?.code, "timed_out");
  assert.equal(end?.timedOut, true);
  for (let i = 0; i < 100 && aborts === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(aborts >= 1, "Model.abort を呼ぶ");
  const fast = fakeSdk({ kagent: INFO });
  const evs2 = await collect(kurocoAgentPlugin("kagent", INFO as never, fast.sdk).create(deps).start(req({ timeoutMs: 40 }), new AbortController().signal) as never);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(evs2.length, 1);
  assert.equal(evs2[0]?.result?.outcome, "ok");
});
