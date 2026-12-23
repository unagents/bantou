import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Model, Options } from "@kuroco/contract";
import type { AgentExports, AgentInfo, SdkConfig } from "@kuroco/runtime";
import { configureKurocoSdk, createKurocoModel, loadKurocoAgents, createKurocoAgentPlacer, KUROCO_SDK_DEFAULT_LIMITS } from "../../src/kuroco/index.ts";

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

// loadKurocoAgents: SDK の代わりの物。fail(n) が値を返した回の loadAgent はそれを投げる。
function fakeLoader(fail: (n: number) => unknown) {
  const log: string[] = [];
  let names = ["codex"];
  let n = 0;
  return {
    log,
    listAgents: (): string[] => [...names],
    async loadAgent(url: string, o?: { sha256?: string }): Promise<void> {
      log.push(`load ${url} ${o?.sha256 ?? ""}`);
      const e = fail(++n);
      if (e !== undefined) throw e;
      names = ["codex"];
    },
    async removeAgent(name: string): Promise<void> { log.push(`remove ${name}`); names = names.filter((x) => x !== name); },
  };
}
const SHA = "a".repeat(64);
const URL2 = "https://dist.example.com/0.2.0/p.tar.gz";
const sdkError = (code: string): Error => Object.assign(new Error(code), { code });

test("loadKurocoAgents: url と sha256 を loadAgent へ 1 回渡す", async () => {
  const sdk = fakeLoader(() => undefined);
  assert.deepEqual(await loadKurocoAgents({ url: URL2, sha256: SHA, replace: ["codex"] }, sdk), { replaced: [] });
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: agent_name_taken でも replace が無ければ外さずにそのまま投げる", async () => {
  const err = sdkError("agent_name_taken");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA }, sdk), (e) => e === err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA, replace: ["ghost"] }, sdk), (e) => e === err);
  assert.equal(sdk.log.filter((l) => l.startsWith("remove")).length, 0);
});

test("loadKurocoAgents: agent_name_taken の時、replace に在って登録済みの名前だけを外して入れ直す", async () => {
  const sdk = fakeLoader((n) => (n === 1 ? sdkError("agent_name_taken") : undefined));
  assert.deepEqual(await loadKurocoAgents({ url: URL2, sha256: SHA, replace: ["codex", "ghost", "codex"] }, sdk), { replaced: ["codex"] });
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`, "remove codex", `load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: 他の失敗（sha256 の不一致など）では外さない", async () => {
  const err = sdkError("sha256_mismatch");
  const sdk = fakeLoader(() => err);
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA, replace: ["codex"] }, sdk), (e) => e === err);
  assert.deepEqual(sdk.log, [`load ${URL2} ${SHA}`]);
});

test("loadKurocoAgents: 入れ直しが失敗したら、外した名前を入れたエラーを投げる", async () => {
  const sdk = fakeLoader((n) => (n === 1 ? sdkError("agent_name_taken") : sdkError("sha256_mismatch")));
  await assert.rejects(loadKurocoAgents({ url: URL2, sha256: SHA, replace: ["codex"] }, sdk), /台帳から外した名前: codex/);
  assert.deepEqual(sdk.listAgents(), []);
});

// createKurocoAgentPlacer: 台帳の代わりの物。アーカイブは codex を 1 つ登録する。別の URL から登録済みなら agent_name_taken。
function fakeLedger(init: Record<string, string> = {}) {
  const log: string[] = [];
  const reg = new Map<string, string>(Object.entries(init));
  return {
    log,
    listAgents: (): string[] => [...reg.keys()],
    async loadAgent(url: string): Promise<void> {
      log.push(`load ${url}`);
      const cur = reg.get("codex");
      if (cur !== undefined && cur !== url) throw sdkError("agent_name_taken");
      reg.set("codex", url);
    },
    async removeAgent(name: string): Promise<void> { log.push(`remove ${name}`); reg.delete(name); },
  };
}
const URL1 = "https://dist.example.com/0.1.0/p.tar.gz";

test("createKurocoAgentPlacer: 配置で増えた名前を返し、同じ pluginId・url・sha256 の 2 回目は loadAgent を呼ばない", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/o.tar.gz" });
  const placer = createKurocoAgentPlacer(sdk);
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { replaced: [], agents: ["codex"], skipped: false });
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { replaced: [], agents: ["codex"], skipped: true });
  assert.deepEqual(sdk.log, [`load ${URL1}`]);
});

test("createKurocoAgentPlacer: 版が変わったら、前に自分が配置した名前だけを外して入れ直す", async () => {
  const sdk = fakeLedger({ other: "https://dist.example.com/x/o.tar.gz" });
  const placer = createKurocoAgentPlacer(sdk);
  await placer.place({ pluginId: "p", url: URL1, sha256: SHA });
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL2, sha256: SHA }), { replaced: ["codex"], agents: ["codex"], skipped: false });
  assert.deepEqual(sdk.log, [`load ${URL1}`, `load ${URL2}`, "remove codex", `load ${URL2}`]);
  assert.deepEqual(sdk.listAgents().sort(), ["codex", "other"]);
});

test("createKurocoAgentPlacer: 自分が配置した覚えの無い名前は外さない（agent_name_taken のまま投げる）", async () => {
  const sdk = fakeLedger({ codex: URL1 });
  const placer = createKurocoAgentPlacer(sdk);
  await assert.rejects(placer.place({ pluginId: "p", url: URL2, sha256: SHA }), (e) => (e as { code?: string }).code === "agent_name_taken");
  assert.deepEqual(sdk.log, [`load ${URL2}`]);
  // 失敗の後も次の配置は進む（順番待ちが詰まらない）
  assert.deepEqual(await placer.place({ pluginId: "p", url: URL1, sha256: SHA }), { replaced: [], agents: [], skipped: false });
});
