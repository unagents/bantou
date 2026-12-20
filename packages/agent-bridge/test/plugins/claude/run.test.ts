import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runClaude,
  type ClaudeRunOptions,
} from "../../../src/plugins/claude/index.ts";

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
  const { killGroup: shared } = await import("@agent-hand/bantou-agent-bridge/runtime/process");
  const killGroup = (c: Parameters<typeof shared>[0], sig: NodeJS.Signals) => shared(c, sig, { mode: "strict" });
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


test("runClaude: onExit は run の終わりに 1 回呼ばれる", async () => {
  const script = `process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"s",result:"ok"}) + "\\n");`;
  await withFake(script, async (exe, dir) => {
    let n = 0;
    const r = await runClaude({ ...base, claude: exe, cwd: dir, onExit: () => { n++; } });
    assert.equal(r.ok, true);
    assert.equal(n, 1);
  });
});

test("runClaude: exit の後も pipe を握る孫がいれば、closeGraceMs の後に pipe を破棄する", async () => {
  const script = `const g=require("child_process").spawn("sleep",["30"],{stdio:["ignore","inherit","inherit"]});process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"s",result:"ok"}) + "\\n");process.on("exit",()=>{});setTimeout(()=>process.exit(0),20);`;
  await withFake(script, async (exe, dir) => {
    let child: import("node:child_process").ChildProcess | undefined;
    const r = await runClaude({ ...base, claude: exe, cwd: dir, closeGraceMs: 200, onSpawn: (c) => { child = c; } });
    try {
      assert.equal(r.ok, true);
      assert.equal(child?.stdout?.destroyed, true);
      assert.equal(child?.stderr?.destroyed, true);
    } finally {
      try { process.kill(-(child?.pid ?? 0), "SIGKILL"); } catch { /* 既に無い */ }
    }
  });
});

const okLine = `JSON.stringify({type:"result",subtype:"success",is_error:false,session_id:"sid-1",result:"done"}) + "\\n"`;

test("runClaude: 成功の result の後に子が終わらず時間切れになっても、成功のまま（理由を替えない）", async () => {
  const script = `
process.stdout.write(${okLine});
setInterval(() => {}, 1000);
`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, timeoutMs: 4000 }); // 子の起動が遅れても、result を読む前に切れない長さ
    assert.equal(r.ok, true, JSON.stringify(r));
    if (r.ok) assert.equal(r.resultText, "done");
  });
});

test("runClaude: 成功の result の後に signal で終わっても、成功のまま", async () => {
  const script = `
process.stdout.write(${okLine}, () => process.kill(process.pid, "SIGTERM"));
setInterval(() => {}, 1000);
`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, timeoutMs: 5000 });
    assert.equal(r.ok, true, JSON.stringify(r));
  });
});

test("runClaude: result の無いまま終わらない子は、従来どおり時間切れ", async () => {
  const script = `setInterval(() => {}, 1000);`;
  await withFake(script, async (exe, dir) => {
    const r = await runClaude({ ...base, claude: exe, cwd: dir, timeoutMs: 300 });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.timedOut, true);
  });
});
