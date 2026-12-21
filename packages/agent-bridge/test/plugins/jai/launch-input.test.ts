/** 起動入力の再検証（合成）。実行子は起こさない。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRegistry, AgentRuntimeError, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";
import { assertJaiLaunchInput } from "../../../src/plugins/jai/launch-input.ts";
import type { ModelCatalog } from "../../../src/plugins/jai/../../runtime/manifest.ts";

const catalog: ModelCatalog = { schemaVersion: 1, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m-value" }] };

const base = (over: Record<string, unknown> = {}): RunRequest => ({
  mode: "interactive",
  cwd: process.cwd(),
  profileRef: "p",
  modelValue: "m-value",
  env: {},
  permissionPolicy: { mode: "default" },
  input: { text: "" },
  ...over,
} as RunRequest);

const code = (fn: () => void): string | undefined => {
  try { fn(); return undefined; } catch (e) { return e instanceof AgentRuntimeError ? e.code : "other"; }
};

test("正しい入力（catalog の value）は通る。model の指定なしも通る", () => {
  assert.doesNotThrow(() => assertJaiLaunchInput(base(), catalog));
  assert.doesNotThrow(() => assertJaiLaunchInput(base({ modelValue: null }), catalog));
  assert.doesNotThrow(() => assertJaiLaunchInput(base({ modelValue: null }), null));
  assert.doesNotThrow(() => assertJaiLaunchInput(base({ modelValue: "m" }), catalog));
  assert.doesNotThrow(() => assertJaiLaunchInput(base({ providerOptions: { jai: { project: "p", agent: "a" } } }), catalog));
  assert.doesNotThrow(() => assertJaiLaunchInput(base({ agentOptions: {} } as never), catalog));
});

test("catalog に無い model・一覧が無い host の model 指定は invalid_request", () => {
  assert.equal(code(() => assertJaiLaunchInput(base({ modelValue: "nope" }), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ modelValue: "m-value" }), null)), "invalid_request");
});

test("未定義キー・空でない agentOptions・raw 引数・env・経路・認証・権限の遠隔指定は invalid_request", () => {
  assert.equal(code(() => assertJaiLaunchInput(base({ extraArgs: ["--danger"] } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ agentOptions: { foo: 1 } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { claude: { extraArgs: ["x"] } } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { jai: { env: { A: "1" } } } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { jai: { command: "/bin/x" } } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { jai: { credentials: { token: "t" } } } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { jai: { agentOptions: { x: 1 } } } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ permissionPolicy: { mode: "default", extraArgs: ["--y"] } } as never), catalog)), "invalid_request");
  assert.equal(code(() => assertJaiLaunchInput(base({ providerOptions: { jai: { workerArgs: ["--z"] } } } as never), catalog)), "invalid_request");
});

test("plugin の start は実行子を起こす前に拒む（interactive と worker）", () => {
  const plugin = createJaiPlugin({
    sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null },
    launch: { command: process.execPath, args: ["no-such-fixture"], env: {} },
    catalog,
  });
  const inst = createRegistry([plugin]).create("jai", testDeps());
  const signal = new AbortController().signal;
  assert.throws(() => inst.start(base({ modelValue: "nope" }), signal), (e: unknown) => e instanceof AgentRuntimeError && e.code === "invalid_request");
  assert.throws(() => inst.start(base({ mode: "worker", modelValue: "nope", input: { text: "hi" } }), signal), (e: unknown) => e instanceof AgentRuntimeError && e.code === "invalid_request");
  assert.throws(() => inst.start(base({ providerOptions: { jai: { args: ["--raw"] } } } as never), signal), (e: unknown) => e instanceof AgentRuntimeError && e.code === "invalid_request");
});
