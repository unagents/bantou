import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync as readGoldenFile } from "node:fs";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import { claudeStreamOptsOf } from "../src/agents/claude/launch.js";
import { buildCodexLaunch } from "../src/agents/codex/launch.js";
import { codexAppServerOf } from "../src/conversation/codex-launch.js";
import { buildJaiLaunch, jaiStartOf } from "../src/agents/jai/launch.js";
import type { LaunchInput } from "../src/agents/types.js";
import * as legacy from "./helpers/legacy-argv-oracle.js";

const cwd = new URL("./", import.meta.url).pathname;
const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({ session: "parity-126", cwd, mode: { kind: "new" }, mcp: {}, secretEnv: {}, home: { id: "default", env: {}, dir: cwd }, cols: 80, rows: 24, host: { hookUrl: () => null, log: () => {} }, ...over });
const exe = { path: "not-executed-agent-126" };

test("Claude parity: baseline", async () => {
  const plan = await createClaudeAdapter({ log: () => {}, mcpUrl: () => null }).buildLaunch(input(), exe, {});
  assert.ok(plan.options?.kind === "claude");
  assert.deepEqual(claudeStreamOptsOf(plan.options), legacy.claudeStreamOptsFromArgs(plan.args));
});
test("Codex parity: baseline", async () => {
  const plan = await buildCodexLaunch(input(), exe, {});
  assert.ok(plan.options?.kind === "codex");
  assert.deepEqual(codexAppServerOf(plan.options), legacy.codexAppServerFromArgs(plan.args));
});
test("JAI parity: baseline", () => {
  const i = input();
  const plan = buildJaiLaunch(i, exe, {});
  assert.ok(plan.options?.kind === "jai");
  assert.deepEqual(jaiStartOf(i), legacy.jaiStartFromArgs(legacy.jaiLaunchArgs(legacy.jaiStartOf(i))));
  assert.deepEqual(plan.options.start, jaiStartOf(i));
});


import { buildClaudeWrapperLaunch, type ClaudeWrapperLaunchInput } from "../src/agents/claude/launch.js";
import { PERMISSION_MODES } from "../src/config.js";

const mcpDefs = {
  local: { command: "not-executed-mcp-126", args: ["--fixture"] },
  remote: { type: "http", url: "https://fixture.invalid/mcp" },
};
const claudeFixtures: { name: string; patch: Partial<ClaudeWrapperLaunchInput> }[] = [
  { name: "model and system instructions", patch: { model: "fixture-model", buildSystem: () => 'system "quoted"\nnext', instructions: "user instructions" } },
  { name: "one configured MCP", patch: { mcpOf: () => ({ servers: { local: mcpDefs.local }, env: {}, allow: ["mcp__local__*"], deny: [], attached: ["local"], skipped: [], coordinator: false }) } },
  { name: "multiple configured MCP and deny", patch: { mcpOf: () => ({ servers: mcpDefs, env: {}, allow: ["mcp__local__*", "mcp__remote__*"], deny: ["mcp__remote__delete"], attached: Object.keys(mcpDefs), skipped: [], coordinator: false }) } },
  { name: "addDirs and reference plugins", patch: { addDirs: ["/fixture/reference-a", "/fixture/reference-b"], referencePlugins: { sync: () => ({ dir: "/fixture/ref-root", pluginDirs: ["/fixture/plugin-a", "/fixture/plugin-b"] }) } } },
  { name: "statusLine and hooks", patch: { mcpUrl: () => "http://127.0.0.1:12600/mcp", statusLineSelf: ["fixture-center-126"] } },
  { name: "resume and startup prompt boundary", patch: { resume: true, prompt: '--model not-a-model --settings {}' } },
  ...PERMISSION_MODES.map(permissionMode => ({ name: `permission ${permissionMode}`, patch: { permissionMode } })),
];
for (const fixture of claudeFixtures) {
  test(`Claude parity: ${fixture.name}`, () => {
    // No real CLI or MCP is executed. Empty outputStyle only attempts to remove
    // the nonexistent style under a deliberately nonexistent fixture directory.
    const plan = buildClaudeWrapperLaunch({
      name: "parity-126", projectPath: cwd + "nonexistent-parity-fixture-126",
      permissionMode: "auto", claudePath: exe.path, resume: false, prompt: "",
      instructions: "", addDirs: [], outputStyle: "", memory: null,
      env: {}, secretEnv: {}, mcpUrl: () => null, log: () => {}, ...fixture.patch,
    });
    const old = legacy.claudeStreamOptsFromArgs(plan.args);
    const current = claudeStreamOptsOf(plan.options);
    for (const key of ["settings", "mcpConfig"] as const) {
      assert.deepEqual(current[key] === undefined ? undefined : JSON.parse(current[key]!), old[key] === undefined ? undefined : JSON.parse(old[key]!), `${key}: JSON meaning`);
      assert.equal(current[key], old[key], `${key}: exact JSON text`);
    }
    assert.deepEqual(current, old);
    if (fixture.patch.mcpUrl) {
      assert.ok(plan.options.settings?.statusLine);
      assert.ok(plan.options.settings?.hooks);
      assert.equal(JSON.parse(current.settings!).statusLine, undefined);
      assert.ok(JSON.parse(current.settings!).hooks);
    }
    if (fixture.patch.prompt) assert.deepEqual(plan.args.slice(-2), ["--", fixture.patch.prompt]);
    if (fixture.patch.referencePlugins) assert.deepEqual(current.pluginDirs, ["/fixture/plugin-a", "/fixture/plugin-b"]);
  });
}

const codexFixtures: { name: string; patch: Partial<LaunchInput> }[] = [
  { name: "model", patch: { model: "fixture-model" } },
  { name: "quoted multiline system instructions", patch: { systemInstructions: 'system "quoted"\nsecond line', userInstructions: "additional instructions" } },
  { name: "multiple MCP", patch: { mcp: mcpDefs } },
  { name: "addDirs", patch: { addDirs: ["/fixture/reference-a", "/fixture/reference-b"] } },
  { name: "resume id", patch: { mode: { kind: "resume", conversationId: "fixture-conversation-126" } } },
  { name: "startup prompt", patch: { startupPrompt: "do the fixture task" } },
  { name: "bang startup prompt", patch: { startupPrompt: "!not-a-shell-command" } },
  { name: "flag-shaped prompt boundary", patch: { startupPrompt: "-- -c ignored=true -m ignored-model" } },
  { name: "combined", patch: { model: "fixture-model", systemInstructions: 'quoted "system"\nnext', mcp: mcpDefs, addDirs: ["/fixture/reference-a"], mode: { kind: "resume", conversationId: "fixture-conversation-126" }, startupPrompt: "!fixture" } },
];
for (const fixture of codexFixtures) {
  test(`Codex parity: ${fixture.name}`, async () => {
    const plan = await buildCodexLaunch(input(fixture.patch), exe, {});
    assert.ok(plan.options?.kind === "codex");
    assert.deepEqual(codexAppServerOf(plan.options), legacy.codexAppServerFromArgs(plan.args));
    assert.ok(plan.args.some(a => a.startsWith("tui.")), "real builder emitted TUI-only config");
    assert.ok(plan.options.config.length > 0, "normal config survives alongside TUI config");
    assert.ok(plan.options.config.every(kv => !/^(tui\.|check_for_update_on_startup=)/.test(kv)));
    if (fixture.patch.model) assert.equal(codexAppServerOf(plan.options).model, fixture.patch.model);
  });
}

const jaiFixtures: { name: string; patch: Partial<LaunchInput> }[] = [
  { name: "model", patch: { model: "fixture-model" } },
  { name: "system instructions", patch: { systemInstructions: "system instructions" } },
  { name: "user instructions", patch: { userInstructions: "user instructions" } },
  { name: "combined instructions", patch: { systemInstructions: "system", userInstructions: "user" } },
  { name: "empty strings", patch: { model: "", systemInstructions: "", userInstructions: "" } },
  { name: "whitespace instructions", patch: { systemInstructions: " \n ", userInstructions: "\t " } },
  { name: "whitespace model retained", patch: { model: " " } },
  { name: "empty MCP", patch: { mcp: {} } },
  { name: "messenger only MCP", patch: { mcp: { "bantou-messenger": mcpDefs.local } } },
  { name: "multiple MCP plus messenger", patch: { mcp: { ...mcpDefs, "bantou-messenger": mcpDefs.local } } },
  { name: "legacy agent project settings ignored", patch: { agentConfig: { agent: "fixture-agent", project: "fixture-project", unknown: "fixture-unknown" } } },
];
for (const fixture of jaiFixtures) {
  test(`JAI parity: ${fixture.name}`, () => {
    const i = input(fixture.patch);
    const plan = buildJaiLaunch(i, exe, {});
    assert.ok(plan.options?.kind === "jai");
    const old = legacy.jaiStartFromArgs(legacy.jaiLaunchArgs(legacy.jaiStartOf(i)));
    assert.deepEqual(jaiStartOf(i), old);
    assert.deepEqual(plan.options.start, old);
    assert.deepEqual(plan.args, []);
    assert.equal("agent" in plan.options.start, false);
    assert.equal("project" in plan.options.start, false);
    assert.equal("bantou-messenger" in (plan.options.start.mcp ?? {}), false);
  });
}

for (const agent of ["Claude", "Codex", "JAI"] as const) {
  test(`${agent} secret separation: options args display versus env`, async () => {
    const marker = "tok-marker-126";
    const i = input({ secretEnv: { BANTOU_SESSION_TOKEN: marker }, mcp: { remote: { type: "http", url: "https://fixture.invalid/mcp", headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}" } } } });
    const plan = agent === "Claude"
      ? await createClaudeAdapter({ log: () => {}, mcpUrl: () => "http://127.0.0.1:12600/mcp", statusLineSelf: ["fixture-center-126"] }).buildLaunch(i, exe, {})
      : agent === "Codex" ? await buildCodexLaunch(i, exe, {}) : buildJaiLaunch(i, exe, {});
    assert.ok(plan.options);
    for (const value of [plan.options, plan.args, plan.display]) assert.equal(JSON.stringify(value).includes(marker), false, "secret must not escape env");
    assert.equal(plan.env.BANTOU_SESSION_TOKEN, marker);
  });
}


import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

test("Claude parity: output style with mocked filesystem", (t) => {
  // Exercise the real launch builder without creating any extra files.
  const writes: string[] = [];
  t.mock.method(fs, "mkdirSync", () => undefined);
  t.mock.method(fs, "writeFileSync", (_path: unknown, body: string) => { writes.push(body); });
  syncBuiltinESMExports();
  try {
    const plan = buildClaudeWrapperLaunch({
      name: "parity-126", projectPath: cwd, permissionMode: "auto",
      claudePath: exe.path, resume: false, prompt: "", instructions: "",
      addDirs: [], outputStyle: "fixture output style", memory: null,
      env: {}, secretEnv: {}, mcpUrl: () => null, log: () => {},
    });
    assert.equal(writes.length, 1);
    assert.ok(writes[0].includes("fixture output style"));
    const old = legacy.claudeStreamOptsFromArgs(plan.args);
    const current = claudeStreamOptsOf(plan.options);
    assert.deepEqual(JSON.parse(current.settings!), JSON.parse(old.settings!), "JSON meaning");
    assert.equal(current.settings, old.settings, "exact JSON text");
    assert.equal(JSON.parse(current.settings!).outputStyle, "bantou");
    assert.deepEqual(current, old);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("Claude oracle normalization: empty settings, statusLine and last flag wins", () => {
  // Synthetic argv: real builder emits each scalar flag once, and always has
  // settings.permissions. These cases document the oracle, not production parity.
  assert.deepEqual(legacy.claudeStreamOptsFromArgs(["--settings", "{}"]), {});
  assert.deepEqual(legacy.claudeStreamOptsFromArgs(["--settings", '{"statusLine":{}}']), {});
  assert.deepEqual(legacy.claudeStreamOptsFromArgs([
    "--model", "first", "--model", "last",
    "--settings", '{"statusLine":{},"hooks":{}}',
    "--", "--model", "ignored",
  ]), { model: "last", settings: '{"hooks":{}}' });
  assert.deepEqual(claudeStreamOptsOf({ kind: "claude", permissionMode: "auto", mcpConfig: null, settings: {} }), { permissionMode: "auto" });
  assert.deepEqual(claudeStreamOptsOf({ kind: "claude", permissionMode: "auto", mcpConfig: null, settings: { statusLine: {} } }), { permissionMode: "auto" });
});

test("Claude oracle: agent-bridge の golden から移した fromArgs の 5 case（値は旧 golden のまま）", () => {
  const cases: Record<string, [string[], Record<string, unknown>]> = {
    none: [[], {}],
    tui: [
      ["--remote-control", "x-cap", "--permission-mode", "default", "--model", "opus", "--append-system-prompt", "S", "--plugin-dir", "/a", "--plugin-dir", "/b", "--mcp-config", "{}", "--settings", '{"statusLine":{"type":"command"},"permissions":{"allow":["a"]}}', "--continue", "--", "start now"],
      { permissionMode: "default", model: "opus", appendSystemPrompt: "S", mcpConfig: "{}", settings: '{"permissions":{"allow":["a"]}}', pluginDirs: ["/a", "/b"] },
    ],
    only_status: [["--settings", '{"statusLine":{}}'], {}],
    dash_first: [["--", "--model", "x"], {}],
    dangling: [["--model"], {}],
  };
  assert.equal(Object.keys(cases).length, 5);
  for (const [k, [argv, want]] of Object.entries(cases)) assert.deepEqual(legacy.claudeStreamOptsFromArgs(argv), want, k);
});

test("Codex oracle normalization: malformed config and prompt boundary", () => {
  // Real builder's conf(key, value) always emits key=value; arbitrary -c argv
  // is not an input of that builder. Prompt boundary is also covered above.
  assert.deepEqual(legacy.codexAppServerFromArgs([
    "-c", "no-equals", "-c", "tui.fixture=true", "-c", "ordinary=true",
    "-m", "first", "-m", "last", "--", "-c", "ignored=true", "-m", "ignored",
  ]), { extraArgs: ["-c", "ordinary=true"], model: "last" });
});

test("JAI oracle normalization: invalid scalars unknown keys and empty MCP", () => {
  // Synthetic start only: LaunchInput's model is typed string, instructions
  // are checked, and agent/project/unknown keys are not copied by jaiStartOf.
  assert.deepEqual(legacy.jaiStartFromArgs([legacy.JAI_START_FLAG, JSON.stringify({
    agent: "", model: 126, project: false, instructions: "", mcp: {}, unknown: "ignored",
  })]), {});
  assert.deepEqual(legacy.jaiStartFromArgs([legacy.JAI_START_FLAG, JSON.stringify({
    agent: "fixture-agent", model: "fixture-model", project: "fixture-project", instructions: " ",
  })]), { agent: "fixture-agent", model: "fixture-model", project: "fixture-project", instructions: " " });
});

// agent-bridge の golden（移す前の出力を固定した物）の入力。Issue #126 で src の claudeStreamOptsFromArgs を外したので、
// 試験専用 oracle が旧実装と同じ結果を返す事をここで確かめる。
const FROM_ARGS_CASES: Record<string, string[]> = {
  none: [],
  tui: ["--remote-control", "x-cap", "--permission-mode", "default", "--model", "opus", "--append-system-prompt", "S", "--plugin-dir", "/a", "--plugin-dir", "/b", "--mcp-config", "{}", "--settings", "{\"statusLine\":{\"type\":\"command\"},\"permissions\":{\"allow\":[\"a\"]}}", "--continue", "--", "start now"],
  only_status: ["--settings", "{\"statusLine\":{}}"],
  dash_first: ["--", "--model", "x"],
  dangling: ["--model"],
};

test("Claude oracle: golden の fromArgs と同じ結果（oracle が旧実装のまま）", () => {
  const golden = (JSON.parse(readGoldenFile(new URL("../../agent-bridge/test/plugins/claude/golden/stream-args.json", import.meta.url), "utf8")) as { fromArgs: Record<string, unknown> }).fromArgs;
  for (const [k, v] of Object.entries(FROM_ARGS_CASES)) assert.deepEqual(legacy.claudeStreamOptsFromArgs(v), golden[k], k);
  assert.equal(Object.keys(FROM_ARGS_CASES).length, Object.keys(golden).length);
});
