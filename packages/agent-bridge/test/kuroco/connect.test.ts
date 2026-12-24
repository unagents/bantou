import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Model, Options } from "@kuroco/contract";
import type { AgentExports, AgentInfo, SdkConfig } from "@kuroco/runtime";
import { configureKurocoSdk, createKurocoModel, loadKurocoAgents, createKurocoAgentPlacer, placeReadyKurocoArtifact, KUROCO_SDK_DEFAULT_LIMITS } from "../../src/kuroco/index.ts";

// SDK を呼ぶ結線の確かめ。SDK の代わりの物を渡す（singleton の kuroco の設定を試験から書き換えない。通信・配置もしない）。
const DIR = join(import.meta.dirname, ".kuroco-connect-never-created");
const model = (): Model => ({ query: async function* () {}, abort: async () => {} });
const AGENTS: Record<string, AgentInfo> = {
  claude: { models: [{ key: "opus", value: "claude-opus" }, { key: "sonnet", value: "claude-sonnet" }], defaultModel: "sonnet" },
};

function fakeSdk(exportsOf: (name: string) => AgentExports) {
  const calls: { name: string; options: Options }[] = [];
  return {
    calls,
    agents: AGENTS,
    async createAgent(name: string, options: Options): Promise<AgentExports> {
      calls.push({ name, options });
      return exportsOf(name);
    },
  };
}

test("configureKurocoSdk: 方針から作った設定を configure へ 1 回渡し、配置先は作らない", () => {
  const got: SdkConfig[] = [];
  configureKurocoSdk({ manifestPath: join(DIR, "agents.json"), agentsDir: join(DIR, "agents"), allowedOrigins: ["https://dist.example.com"] }, { configure: (c) => { got.push(c); } });
  assert.equal(got.length, 1);
  assert.equal(got[0]?.manifestPath, join(DIR, "agents.json"));
  assert.equal(got[0]?.agentsDir, join(DIR, "agents"));
  assert.deepEqual(got[0]?.limits, { ...KUROCO_SDK_DEFAULT_LIMITS });
  assert.equal(typeof got[0]?.resolveSourceAccess, "function");
  assert.equal(existsSync(DIR), false);
});

test("configureKurocoSdk: 方針が誤りなら configure を呼ばずに投げる", () => {
  let called = 0;
  assert.throws(() => configureKurocoSdk({ manifestPath: "relative/agents.json", agentsDir: join(DIR, "agents"), allowedOrigins: [] }, { configure: () => { called++; } }), /manifestPath/);
  assert.equal(called, 0);
});

test("createKurocoModel: modelKey を省くと defaultModel の Model を返し、options をそのまま createAgent へ渡す", async () => {
  const opus = model();
  const sonnet = model();
  const sdk = fakeSdk(() => ({ opus: () => opus, sonnet: () => sonnet }));
  const options: Options = { cwd: "/work", permissionMode: "default" };
  assert.equal(await createKurocoModel({ agent: "claude", options }, sdk), sonnet);
  assert.equal(await createKurocoModel({ agent: "claude", modelKey: "opus", options }, sdk), opus);
  assert.equal(sdk.calls.length, 2, "Model を作るたびに createAgent を呼ぶ（設定を持ち回らない）");
  assert.equal(sdk.calls[0]?.name, "claude");
  assert.equal(sdk.calls[0]?.options, options);
});

test("createKurocoModel: 配置されていないエージェント・一覧に無いモデルは createAgent を呼ばずに断る", async () => {
  const sdk = fakeSdk(() => ({ sonnet: model }));
  await assert.rejects(createKurocoModel({ agent: "codex", options: {} }, sdk), /配置されていないエージェント: codex/);
  await assert.rejects(createKurocoModel({ agent: "toString", options: {} }, sdk), /配置されていないエージェント/);
  await assert.rejects(createKurocoModel({ agent: "claude", modelKey: "haiku", options: {} }, sdk), /無いモデル: haiku/);
  assert.equal(sdk.calls.length, 0);
});

test("createKurocoModel: manifest に在るのに export が無いモデルは断る（別のモデルへ替えない）", async () => {
  const sdk = fakeSdk(() => ({ opus: model }));
  await assert.rejects(createKurocoModel({ agent: "claude", options: {} }, sdk), /モデル sonnet を export していない/);
  assert.equal(sdk.calls.length, 1);
});

// loadKurocoAgents: SDK の代わりの物。fail(n) が値を返した回の loadAgent はそれを投げる。台帳から外す口は持たせない（呼べば型で落ちる）。
function fakeLoader(fail: (n: number) => unknown) {
  const log: string[] = [];
  let n = 0;
  return {
    log,
    async loadAgent(url: string, o?: { sha256?: string }): Promise<void> {
      log.push(`load ${url} ${o?.sha256 ?? ""}`);
      const e = fail(++n);
      if (e !== undefined) throw e;
    },
  };
}
const SHA = "a".repeat(64);
const URL2 = "https://dist.example.com/0.2.0/p.tar.gz";
const sdkError = (code: string): Error => Object.assign(new Error(code), { code });

test("loadKurocoAgents: url と sha256 を loadAgent へ 1 回渡す", async () => {
  const sdk = fakeLoader(() => undefined);
  assert.equal(await loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), undefined);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: agent_name_taken はそのまま投げ、入れ直さない（loadAgent は 1 回）", async () => {
  const err = sdkError("agent_name_taken");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), (e) => e === err);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: 他の失敗（sha256 の不一致など）もそのまま投げる", async () => {
  const err = sdkError("sha256_mismatch");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), (e) => e === err);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

// createKurocoAgentPlacer: 台帳の代わりの物。アーカイブは codex を 1 つ登録する。別の URL から登録済みなら agent_name_taken で、台帳は変えない。
function fakeLedger(init: Record<string, string> = {}) {
  const log: string[] = [];
  const reg = new Map<string, string>(Object.entries(init));
  return {
    log,
    sourceOf: (name: string): string | undefined => reg.get(name),
    listAgents: (): string[] => [...reg.keys()],
    async loadAgent(url: string): Promise<void> {
      log.push(`load ${url}`);
      const cur = reg.get("codex");
      if (cur !== undefined && cur !== url) throw sdkError("agent_name_taken");
      reg.set("codex", url);
    },
  };
}
const URL1 = "https://dist.example.com/0.1.0/p.tar.gz";

test("createKurocoAgentPlacer: 配置で増えた名前を返し、同じ pluginId・url・sha256 の 2 回目は loadAgent を呼ばない", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/o.tar.gz" });
  const placer = createKurocoAgentPlacer(sdk);
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { agents: ["codex"], skipped: false });
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { agents: ["codex"], skipped: true });
  assert.deepEqual(sdk.log, [`load ${URL1}`]);
});

test("createKurocoAgentPlacer: 版が変わった配置は agent_name_taken のまま投げ、前の版の登録が残る（外さない）", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/o.tar.gz" });
  const placer = createKurocoAgentPlacer(sdk);
  await placer.place({ pluginId: "p", url: URL1, sha256: SHA });
  await assert.rejects(placer.place({ pluginId: "p", url: URL2, sha256: SHA }), (e) => (e as { code?: string }).code === "agent_name_taken");
  assert.deepEqual(sdk.log, [`load ${URL1}`, `load ${URL2}`]);
  assert.equal(sdk.sourceOf("codex"), URL1);
  assert.deepEqual(sdk.listAgents().sort(), ["codex", "other"]);
  // 失敗した版は配置済みとして覚えない。前の版は配置済みのまま。
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { agents: ["codex"], skipped: true });
});

test("createKurocoAgentPlacer: 起動し直した後（覚えが無い）も、別の URL の同名は外さない。失敗の後も次の配置は進む", async () => {
  const sdk = fakeLedger({ codex: URL1 });
  const placer = createKurocoAgentPlacer(sdk);
  await assert.rejects(placer.place({ pluginId: "p", url: URL2, sha256: SHA }), (e) => (e as { code?: string }).code === "agent_name_taken");
  assert.deepEqual(sdk.log, [`load ${URL2}`]);
  assert.equal(sdk.sourceOf("codex"), URL1);
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { agents: [], skipped: false });
});

// placeReadyKurocoArtifact: 配置の代わりの物を渡す。
const READY = { pluginId: "p", pluginVersion: "0.2.0", sourceUrl: "https://dist.example.com/list/versions.json", archive: "../0.2.0/p.tar.gz", sha256: SHA };

test("placeReadyKurocoArtifact: 相対の archive を版一覧の URL を基準に解いて配置し、増えた名前を記録する", async () => {
  const got: unknown[] = [];
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async (q) => { got.push(q); return { agents: ["codex"], skipped: false }; }, (m) => void logs.push(m));
  assert.deepEqual(got, [{ pluginId: "p", url: URL2, sha256: SHA }]);
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置した（増えたエージェント: codex）"]);
});

test("placeReadyKurocoArtifact: 絶対の archive はそのまま渡し、配置済み（skipped）なら記録しない", async () => {
  const got: { url: string }[] = [];
  const logs: string[] = [];
  await placeReadyKurocoArtifact({ ...READY, archive: URL1 }, async (q) => { got.push(q); return { agents: ["codex"], skipped: true }; }, (m) => void logs.push(m));
  assert.deepEqual(got.map((q) => q.url), [URL1]);
  assert.deepEqual(logs, []);
});

test("placeReadyKurocoArtifact: URL を作れない時は配置を呼ばずに記録する", async () => {
  let called = 0;
  const logs: string[] = [];
  await placeReadyKurocoArtifact({ ...READY, sourceUrl: "not a url", archive: "p.tar.gz" }, async () => { called++; return { agents: [], skipped: false }; }, (m) => void logs.push(m));
  assert.equal(called, 0);
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: アーカイブの URL を作れない"]);
});

test("placeReadyKurocoArtifact: agent_name_taken は投げずに、前の版を残す旨を記録する", async () => {
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async () => { throw sdkError("agent_name_taken"); }, (m) => void logs.push(m));
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: 同名のエージェントが別の URL（前の版）から登録済み。SDK に版を入れ替える口が無いので、前の版の登録のまま残す（agent_name_taken）"]);
});

test("placeReadyKurocoArtifact: 他の配置の失敗も投げずに記録する", async () => {
  const logs: string[] = [];
  await placeReadyKurocoArtifact(READY, async () => { throw sdkError("sha256_mismatch"); }, (m) => void logs.push(m));
  assert.deepEqual(logs, ["p@0.2.0 を SDK へ配置できない: sha256_mismatch"]);
});
