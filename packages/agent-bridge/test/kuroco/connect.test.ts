import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Model, Options } from "@kuroco/contract";
import type { AgentExports, AgentInfo, SdkConfig } from "@kuroco/runtime";
import { configureKurocoSdk, createKurocoModel, KUROCO_SDK_DEFAULT_LIMITS } from "../../src/kuroco/index.ts";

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
