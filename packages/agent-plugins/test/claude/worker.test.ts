import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildClaudeArgs,
  buildWorkerSettings,
  WORKER_SETTING_SOURCES,
  readResultDetails,
  readResultEnvelope,
  type ClaudeRunOptions,
} from "../../src/claude/index.ts";

const base: ClaudeRunOptions = {
  claude: "claude",
  sessionId: "sid-1",
  mode: "new",
  prompt: "do it",
  cwd: ".",
  permissionMode: "auto",
  allowedTools: [],
  disallowedTools: [],
  extraArgs: [],
  timeoutMs: 5000,
};

test("claude: buildClaudeArgs new（ツール指定なし）", () => {
  assert.deepEqual(buildClaudeArgs(base), [
    "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto",
    "--settings", "{\"sandbox\":{\"enabled\":false},\"enabledPlugins\":{\"remember@claude-plugins-official\":false}}", "--setting-sources", "project,local",
    "--session-id", "sid-1", "--", "do it",
  ]);
});

test("claude: capBashSandbox true は --settings に sandbox を入れず、remember の plugin は切る（new / resume）", () => {
  for (const mode of ["new", "resume"] as const) {
    const args = buildClaudeArgs({ ...base, mode, capBashSandbox: true });
    assert.equal(args.filter((a) => a === "--settings").length, 1);
    const i = args.indexOf("--settings");
    assert.deepEqual(JSON.parse(args[i + 1]), { enabledPlugins: { "remember@claude-plugins-official": false } });
    assert.ok(i < args.indexOf(mode === "new" ? "--session-id" : "--resume"));
  }
});

test("claude: --settings の enabledPlugins は remember だけを false にする（sandbox を切る時・切らない時、new / resume）", () => {
  for (const capBashSandbox of [undefined, false, true]) {
    for (const mode of ["new", "resume"] as const) {
      const args = buildClaudeArgs({ ...base, mode, capBashSandbox });
      assert.equal(args.filter((a) => a === "--settings").length, 1);
      const v = JSON.parse(args[args.indexOf("--settings") + 1]);
      assert.deepEqual(v.enabledPlugins, { "remember@claude-plugins-official": false });
      assert.deepEqual(v.sandbox, capBashSandbox === true ? undefined : { enabled: false });
      assert.deepEqual(Object.keys(v).sort(), capBashSandbox === true ? ["enabledPlugins"] : ["enabledPlugins", "sandbox"]);
    }
  }
});

test("claude: --settings は new / resume とも既定で付き、id と -- の前・値は 1 つ", () => {
  for (const mode of ["new", "resume"] as const) {
    const args = buildClaudeArgs({ ...base, mode, allowedTools: ["Bash"], extraArgs: ["--model", "m"] });
    const i = args.indexOf("--settings");
    assert.ok(i > 0);
    assert.equal(args[i + 1], buildWorkerSettings(false));
    assert.deepEqual(JSON.parse(args[i + 1]), {
      sandbox: { enabled: false },
      enabledPlugins: { "remember@claude-plugins-official": false },
    });
    assert.ok(i < args.indexOf(mode === "new" ? "--session-id" : "--resume"));
    assert.ok(i < args.indexOf("--"));
    // 値の直後は次のフラグ（--setting-sources、その後に extraArgs）で、可変長引数に飲まれない
    assert.equal(args[i + 2], "--setting-sources");
    assert.equal(args[i + 4], "--model");
  }
});

test("claude: --setting-sources project,local は new / resume とも 1 つ付き、値は 1 要素。--settings の後・extraArgs の前", () => {
  for (const mode of ["new", "resume"] as const) {
    const args = buildClaudeArgs({ ...base, mode, allowedTools: ["Bash"], extraArgs: ["--model", "m"] });
    assert.equal(args.filter((a) => a === "--setting-sources").length, 1);
    const i = args.indexOf("--setting-sources");
    assert.equal(args[i + 1], "project,local");
    assert.equal(args[i + 1], WORKER_SETTING_SOURCES);
    assert.equal(args.filter((a) => a === "--settings").length, 1);
    assert.ok(args.indexOf("--settings") < i);
    assert.ok(i < args.indexOf("--model"));
    assert.ok(i < args.indexOf(mode === "new" ? "--session-id" : "--resume"));
    assert.ok(i < args.indexOf("--"));
  }
});

test("claude: buildClaudeArgs resume + ツール + extraArgs", () => {
  assert.deepEqual(
    buildClaudeArgs({
      ...base,
      mode: "resume",
      allowedTools: ["Bash", "Read"],
      disallowedTools: ["Edit"],
      extraArgs: ["--model", "m"],
    }),
    [
      "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto",
      "--allowedTools", "Bash", "Read", "--disallowedTools", "Edit",
      "--settings", "{\"sandbox\":{\"enabled\":false},\"enabledPlugins\":{\"remember@claude-plugins-official\":false}}", "--setting-sources", "project,local", "--model", "m",
      "--resume", "sid-1", "--", "do it",
    ],
  );
});

test("claude: extraAllowedTools・extraDisallowedTools は config の値の後ろに足す。config が空でも付く", () => {
  const args = buildClaudeArgs({
    ...base,
    allowedTools: [],
    disallowedTools: ["Edit"],
    extraAllowedTools: ["mcp__bantou__bash", "mcp__bantou__prepare_workspace"],
    extraDisallowedTools: ["Bash(git clone:*)"],
  });
  const i = args.indexOf("--allowedTools");
  assert.deepEqual(args.slice(i, i + 6), ["--allowedTools", "mcp__bantou__bash", "mcp__bantou__prepare_workspace", "--disallowedTools", "Edit", "Bash(git clone:*)"]);
  const only = buildClaudeArgs({ ...base, disallowedTools: [], extraDisallowedTools: ["Bash(git clone:*)"] });
  assert.deepEqual(only.slice(only.indexOf("--disallowedTools"), only.indexOf("--disallowedTools") + 2), ["--disallowedTools", "Bash(git clone:*)"]);
});

test("claude: jsonSchema は --json-schema <値 1 つ> で、-- の前・session id の前に付く。無ければ付けない", () => {
  const schema = '{"type":"object"}';
  for (const mode of ["new", "resume"] as const) {
    const args = buildClaudeArgs({ ...base, mode, jsonSchema: schema, extraArgs: ["--model", "m"] });
    const i = args.indexOf("--json-schema");
    assert.ok(i > 0);
    assert.equal(args[i + 1], schema);
    assert.equal(args[i + 2], "--model");
    assert.ok(i < args.indexOf("--"));
    assert.ok(i < args.indexOf(mode === "new" ? "--session-id" : "--resume"));
  }
  assert.equal(buildClaudeArgs(base).includes("--json-schema"), false);
});

test("claude: readResultEnvelope は structured_output と session_id も返す", () => {
  assert.deepEqual(
    readResultEnvelope('{"type":"result","subtype":"success","is_error":false,"session_id":"s","result":"","structured_output":{"a":1}}'),
    { ok: true, sessionId: "s", resultText: "", structuredOutput: { a: 1 } },
  );
});

test("claude: readResultEnvelope", () => {
  assert.deepEqual(
    readResultEnvelope('{"type":"result","subtype":"success","is_error":false,"session_id":"s","result":"hi"}'),
    { ok: true, sessionId: "s", resultText: "hi" },
  );
  assert.deepEqual(
    readResultEnvelope('{"type":"result","subtype":"success"}'),
    { ok: true, sessionId: null, resultText: "" },
  );
  assert.equal(readResultEnvelope('{"type":"result","subtype":"success","is_error":true}'), null);
  assert.equal(readResultEnvelope('{"type":"result","subtype":"error_max_turns"}'), null);
  assert.equal(readResultEnvelope('{"type":"assistant"}'), null);
  assert.equal(readResultEnvelope("not json"), null);
  assert.equal(readResultEnvelope("[]"), null);
});

async function withFake(script: string, fn: (exe: string, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bantou-claude-test-"));
  try {
    const exe = join(dir, "fake-claude");
    await writeFile(exe, `#!/usr/bin/env node\n${script}\n`);
    await chmod(exe, 0o755);
    await fn(exe, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("claude: mcp-config（JSON の文字列）/ append-system-prompt（文）/ extraAllowedTools の並び。file の path の option は使わない", () => {
  const mcpConfig = JSON.stringify({ mcpServers: { bantou: { type: "http", url: "http://127.0.0.1:1/mcp", headers: { "x-bantou-worker-id": "w-1" } } } });
  const prompt = "あなたは bantou の worker。\n- 1 行目\n-- で始まる行";
  const args = buildClaudeArgs({
    ...base,
    allowedTools: ["Bash"],
    extraAllowedTools: ["mcp__bantou__report"],
    mcpConfig,
    appendSystemPrompt: prompt,
    extraArgs: ["--model", "m"],
  });
  assert.deepEqual(args, [
    "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto",
    "--allowedTools", "Bash", "mcp__bantou__report",
    "--settings", "{\"sandbox\":{\"enabled\":false},\"enabledPlugins\":{\"remember@claude-plugins-official\":false}}", "--setting-sources", "project,local",
    "--mcp-config", mcpConfig,
    "--append-system-prompt", prompt,
    "--model", "m",
    "--session-id", "sid-1", "--", "do it",
  ]);
  assert.ok(!args.includes("--append-system-prompt-file"));
  // resume も同じ形（--resume だけが違う）
  const resumed = buildClaudeArgs({ ...base, mode: "resume", mcpConfig, appendSystemPrompt: prompt });
  assert.deepEqual(resumed.slice(resumed.indexOf("--mcp-config"), resumed.indexOf("--mcp-config") + 4), ["--mcp-config", mcpConfig, "--append-system-prompt", prompt]);
  assert.deepEqual(resumed.slice(-4), ["--resume", "sid-1", "--", "do it"]);
  // 追加の許可だけでも --allowedTools が付く
  assert.deepEqual(
    buildClaudeArgs({ ...base, extraAllowedTools: ["a"] }).slice(6, 9),
    ["--allowedTools", "a", "--settings"],
  );
});

const RESULT_OK = {
  type: "result", subtype: "success", is_error: false, session_id: "sid-1", result: "r",
  usage: { input_tokens: 38, cache_creation_input_tokens: 102587, cache_read_input_tokens: 1707521, output_tokens: 12035, iterations: [
    { input_tokens: 5, output_tokens: 9, cache_read_input_tokens: 50, cache_creation_input_tokens: 1 },
    { input_tokens: 2, output_tokens: 610, cache_read_input_tokens: 111201, cache_creation_input_tokens: 995 },
  ] },
  modelUsage: {
    "claude-haiku-5-5": { inputTokens: 36694, outputTokens: 1599, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200000 },
    "claude-sonnet-5-5": { inputTokens: 38, outputTokens: 12035, cacheReadInputTokens: 1707521, cacheCreationInputTokens: 102587, contextWindow: 1000000 },
  },
};

test("readResultDetails: 最後の応答の context（累計でなく iterations の最後）と主モデルの contextWindow を読む", () => {
  const d = readResultDetails(JSON.stringify(RESULT_OK));
  assert.deepEqual(d.usage, { contextTokens: 2 + 111201 + 995, contextWindow: 1_000_000 });
  assert.equal(d.errorText, null);
});

test("readResultDetails: is_error の result 文・errors 配列を error 文にする。result 行でなければ全部 null", () => {
  assert.equal(readResultDetails('{"type":"result","subtype":"success","is_error":true,"result":"Prompt is too long"}').errorText, "Prompt is too long");
  assert.equal(readResultDetails('{"type":"result","subtype":"error_during_execution","errors":["a","b"]}').errorText, "a; b");
  assert.deepEqual(readResultDetails('{"type":"assistant"}'), { usage: null, errorText: null });
  assert.deepEqual(readResultDetails("not json"), { usage: null, errorText: null });
  assert.equal(readResultDetails('{"type":"result","subtype":"success","is_error":true,"result":"x"}').usage, null);
});

test("claude: workerArgs（launch の画面の引数）は extraArgs の直後、--model・--session-id / --resume・-- の前に付く（new / resume）", () => {
  const S = "{\"sandbox\":{\"enabled\":false},\"enabledPlugins\":{\"remember@claude-plugins-official\":false}}";
  for (const mode of ["new", "resume"] as const) {
    const args = buildClaudeArgs({
      ...base,
      mode,
      mcpConfig: "{}",
      jsonSchema: "{}",
      extraArgs: ["--x", "1"],
      workerArgs: ["--settings", "{\"a\":1}", "--verbose"],
      model: "opus",
    });
    assert.deepEqual(args, [
      "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto",
      "--settings", S, "--setting-sources", "project,local",
      "--mcp-config", "{}", "--json-schema", "{}",
      "--x", "1",
      "--settings", "{\"a\":1}", "--verbose",
      "--model", "opus",
      mode === "new" ? "--session-id" : "--resume", "sid-1", "--", "do it",
    ]);
    // 後勝ち: 値を 1 つしか持てない --settings は、画面の値（後ろ）が server の値（前）より後に在る
    const settings = args.flatMap((a, i) => (a === "--settings" ? [i] : []));
    assert.equal(settings.length, 2);
    assert.equal(args[settings[1] + 1], "{\"a\":1}");
    assert.ok(settings[1] > args.indexOf("--x"), "extraArgs の後ろ");
    // --model は workerArgs の後ろ（launch の model が勝つ）。-- の後ろには何も付けない
    assert.ok(args.indexOf("--model") > args.lastIndexOf("--verbose"));
    assert.deepEqual(args.slice(args.indexOf("--") + 1), ["do it"]);
  }
});

test("claude: workerArgs の --model は launch の model に負ける（launch の model が後ろ）。model が無ければ workerArgs の --model が残る", () => {
  const withModel = buildClaudeArgs({ ...base, workerArgs: ["--model", "sonnet"], model: "opus" });
  const ms = withModel.flatMap((a, i) => (a === "--model" ? [withModel[i + 1]] : []));
  assert.deepEqual(ms, ["sonnet", "opus"]);
  const noModel = buildClaudeArgs({ ...base, workerArgs: ["--model", "sonnet"] });
  assert.deepEqual(noModel.flatMap((a, i) => (a === "--model" ? [noModel[i + 1]] : [])), ["sonnet"]);
});

test("claude: workerArgs が無い・空の配列なら、今までと同じ引数", () => {
  const before = buildClaudeArgs({ ...base, extraArgs: ["--x"], model: "m" });
  assert.deepEqual(buildClaudeArgs({ ...base, extraArgs: ["--x"], model: "m", workerArgs: [] }), before);
  assert.deepEqual(buildClaudeArgs({ ...base, extraArgs: ["--x"], model: "m", workerArgs: undefined }), before);
});
