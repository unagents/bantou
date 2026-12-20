import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildClaudeArgs,
  buildWorkerSettings,
  WORKER_SETTING_SOURCES,
  readResultDetails,
  readResultEnvelope,
  runClaude,
  type ClaudeRunOptions,
} from "../../../../server/utils/bantou/claude";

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

test("runClaude: 最後の result の structured_output を返す", async () => {
  const script = `
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-9",result:"",structured_output:{lastType:"report",status:"success",content:"ok"}}) + "\\n");
`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.sessionId, "sid-9");
      assert.deepEqual(r.structuredOutput, { lastType: "report", status: "success", content: "ok" });
    }
  });
});

test("runClaude: 成功（最終行に改行無し、ログ追記）", async () => {
  const script = `
process.stdout.write(JSON.stringify({type:"system"}) + "\\n");
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-1",result:"kicked"}));
`;
  await withFake(script, async (exe, dir) => {
    const logFile = join(dir, "logs", "sid-1.jsonl");
    const r = await runClaude({ ...base, claude: exe, cwd: dir, logFile });
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.resultText, "kicked");
      assert.equal(r.sessionId, "sid-1");
    }
    const text = await readFile(logFile, "utf8");
    const lines = text.trim().split("\n");
    assert.match(lines[0], /^# \d{4}-.*mode=new session=sid-1$/);
    assert.equal(lines.length, 3);
  });
});

test("runClaude: env が子プロセスに渡る", async () => {
  const script = `
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-1",result:process.env.BANTOU_TEST_X}));
`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, env: { ...process.env, BANTOU_TEST_X: "hello" } });
    assert.ok(r.ok);
    if (r.ok) assert.equal(r.resultText, "hello");
  });
});

test("runClaude: 非ゼロ終了は stderr を detail にする", async () => {
  await withFake(`console.error("boom"); process.exit(3);`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) {
      assert.equal(r.detail, "boom");
      assert.equal(r.sessionMissing, false);
      assert.equal(r.timedOut, false);
    }
  });
});

test("runClaude: stderr 無しの非ゼロ終了は終了コード", async () => {
  await withFake(`process.exit(2);`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) assert.equal(r.detail, "終了コード 2");
  });
});

test("runClaude: タイムアウト", async () => {
  await withFake(`setTimeout(() => {}, 60000);`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, timeoutMs: 200 });
    assert.ok(!r.ok);
    if (!r.ok) {
      assert.equal(r.timedOut, true);
      assert.equal(r.detail, "タイムアウト (200ms)");
    }
  });
});

test("runClaude: session 無しを sessionMissing として返す", async () => {
  await withFake(`console.error("No conversation found with session ID: x"); process.exit(1);`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, mode: "resume" });
    assert.ok(!r.ok);
    if (!r.ok) assert.equal(r.sessionMissing, true);
  });
});

test("runClaude: 成功として読めない応答は失敗", async () => {
  await withFake(`console.log(JSON.stringify({type:"result",subtype:"success",is_error:true}));`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) assert.equal(r.detail, "応答が成功として読み取れない");
  });
});

test("runClaude: 起動できない実行ファイルは reject せず失敗", async () => {
  const r = await runClaude({ ...base, claude: "/nonexistent/claude-xyz" });
  assert.ok(!r.ok);
  if (!r.ok) assert.match(r.detail, /^claude を起動できない/);
});

test("killGroup: pid 無しの子は child.kill に落ちる。実プロセスは process group ごと止める", async () => {
  const { killGroup } = await import("../../../../server/utils/bantou/claude");
  const sent: string[] = [];
  killGroup({ pid: undefined, kill: (s?: NodeJS.Signals | number) => (sent.push(String(s)), true) }, "SIGTERM");
  assert.deepEqual(sent, ["SIGTERM"]);

  // sh が孫の sleep を起動する。detached（setsid）で起動し group kill で孫まで消えることを確認する
  const { spawn } = await import("node:child_process");
  const sh = spawn("sh", ["-c", "sleep 30 & echo $!; wait"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const grand = await new Promise<number>((res) => sh.stdout.once("data", (d: Buffer) => res(Number(String(d).trim()))));
  process.kill(grand, 0); // 生きている
  const closed = new Promise<void>((r) => sh.once("close", () => r()));
  killGroup(sh, "SIGKILL");
  await closed;
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(grand, 0), /ESRCH/);
});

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

test("runClaude: onLine は空でない行ごとに呼ばれ、例外は握る。ログ・結果は変わらない", async () => {
  const script = `
process.stdout.write(JSON.stringify({type:"system",subtype:"init"}) + "\\n\\n");
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-1",result:"r"}));
`;
  await withFake(script, async (exe, dir) => {
    const lines: string[] = [];
    const r = await runClaude({
      ...base,
      claude: exe,
      cwd: dir,
      onLine: (l) => {
        lines.push(l);
        throw new Error("握られる");
      },
    });
    assert.ok(r.ok);
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[0]!).subtype, "init");
    assert.equal(JSON.parse(lines[1]!).type, "result");
  });
});

test("runClaude: signal で終了した子は signal を返す。タイムアウトは timedOut", async () => {
  await withFake(`process.kill(process.pid, "SIGKILL");`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) {
      assert.equal(r.signal, "SIGKILL");
      assert.equal(r.detail, "signal SIGKILL で終了");
      assert.equal(r.timedOut, false);
    }
  });
  await withFake(`console.error("boom"); process.exit(3);`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) assert.equal(r.signal, undefined);
  });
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

test("runClaude: 終了コード 1 + result 行が Prompt is too long なら detail と errorText にその文が出る", async () => {
  const script = `
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:true,session_id:"sid-1",result:"Prompt is too long"}) + "\\n");
process.exit(1);
`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(!r.ok);
    if (!r.ok) {
      assert.equal(r.detail, "終了コード 1: Prompt is too long");
      assert.equal(r.errorText, "Prompt is too long");
    }
  });
});

test("runClaude: 成功の result 行から usage を返す", async () => {
  await withFake(`process.stdout.write(JSON.stringify(${JSON.stringify(RESULT_OK)}));`, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir });
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.usage, { contextTokens: 112198, contextWindow: 1_000_000 });
  });
});

test("runClaude: 終了した子の stdout を別 process group の孫が握っていても、猶予の後に結果を返す", async () => {
  await withFake("", async (_exe, dir) => {
    const pidFile = join(dir, "grandchild.pid");
    const exe = join(dir, "fake-claude-orphan");
    // 孫は detached（別 process group）で stdout / stderr を継ぎ、30 秒残る。子は結果を出してすぐ終わる
    await writeFile(
      exe,
      `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
g.unref();
process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-1",result:"done"}) + "\\n");
`,
    );
    await chmod(exe, 0o755);
    const started = Date.now();
    try {
      const r = await runClaude({ ...base, claude: exe, cwd: dir, timeoutMs: 20_000, closeGraceMs: 300 });
      assert.ok(r.ok, JSON.stringify(r));
      if (r.ok) assert.equal(r.resultText, "done");
      assert.ok(Date.now() - started < 10_000, `${Date.now() - started}ms`);
    } finally {
      const pid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
      if (pid > 0) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // 既に居ない
        }
      }
    }
  });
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
