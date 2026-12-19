/** サービスの起動境界を実際の CLI process で通す。host の設定・broker・launchd には触れない。 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertNoHostBroker, brokerEnv, cleanEnv, startFakeBroker } from "./helpers/center-env.js";
import { testTmp } from "./helpers/test-tmp.js";

const centerDir = fileURLToPath(new URL("..", import.meta.url));
// 検証用の起動切替だけに使い、子の環境には渡さない。指定時は通常の起動・監督・state 排他を compiled binary で通す。
const compiledBin = process.env.CENTER_TEST_BIN ? resolve(process.env.CENTER_TEST_BIN) : undefined;
const token = "service-smoke-test-token-0123456789";
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

test(`サービス (${compiledBin ? "compiled; 例外注入のみ Node" : "Node"}): 明示 PATH・別 port の同一 state 排他・正常停止と SIGKILL 後の再起動`, {
  skip: process.platform !== "darwin" || process.getuid?.() === 0 || process.geteuid?.() === 0,
  timeout: 60_000,
}, async () => {
  const work = mkdtempSync(join(testTmp(), "service-smoke-"));
  const home = join(work, "home");
  const state = join(work, "state");
  mkdirSync(home);
  mkdirSync(state);
  const broker = await startFakeBroker();
  const children: { child: ChildProcess; exit: Promise<{ code: number | null; signal: string | null }>; logs: () => string }[] = [];
  const shellMarker = join(work, "shell-was-called");
  const shell = join(work, "forbidden-shell");
  writeFileSync(shell, `#!/bin/sh\nprintf called >> ${JSON.stringify(shellMarker)}\nexit 99\n`);
  chmodSync(shell, 0o755);
  const explicitPath = [...new Set([dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(delimiter);
  const agents = join(state, "agents.json");
  writeFileSync(agents, JSON.stringify({ version: 2, agents: [] }));
  const sentinel = join(state, "sentinel");
  writeFileSync(sentinel, "must not change\n");

  function launch(config: string, supervised = false, fault?: "uncaughtException" | "unhandledRejection") {
    const trigger = join(work, `fault-trigger-${children.length}`);
    const hook = join(work, `fault-hook-${children.length}.mjs`);
    if (fault) {
      // 本番コードに注入用の環境変数や入口を設けない。監督自身でなく daemon のみで発火させる。
      writeFileSync(hook, `import { existsSync } from "node:fs";
if (!process.argv.includes("supervise")) {
  const timer = setInterval(() => {
    if (!existsSync(${JSON.stringify(trigger)}) || process.listenerCount(${JSON.stringify(fault)}) === 0) return;
    clearInterval(timer);
    ${fault === "uncaughtException" ? 'queueMicrotask(() => { throw new Error("service-smoke-injected-uncaughtException"); });' : 'void Promise.reject(new Error("service-smoke-injected-unhandledRejection"));'}
  }, 20);
  timer.unref();
}
`);
    }
    // Node の --import による例外注入は compiled binary には適用しない。
    // 例外経路は Node のまま維持し、それ以外は指定された binary 自身を起動・自己再実行させる。
    const executable = !fault && compiledBin ? compiledBin : process.execPath;
    const prefix = !fault && compiledBin ? [] : ["--import", "tsx", ...(fault ? ["--import", hook] : []), "src/cli.ts"];
    const child = spawn(executable, [...prefix, ...(supervised ? ["service", "supervise"] : []), "--service", "--transport", "http", "--bind", "127.0.0.1", "--config", config], {
      cwd: centerDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: cleanEnv({
        ...brokerEnv(broker), HOME: home, PATH: explicitPath, SHELL: shell,
        CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"),
      }),
    });
    let output = "";
    child.stdout!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr!.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
      child.once("error", reject);
      // stdio の読み取りも完了してからログと終了分類を検査する。
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    // 起動失敗も後の await で報告し、それまでは未処理の rejection にしない。
    void exit.catch(() => {});
    const running = { child, exit, logs: () => output };
    children.push(running);
    return {
      ...running,
      triggerFault: () => {
        assert.ok(fault, "例外注入を指定した process だけ発火できる");
        writeFileSync(trigger, "fire\n");
      },
    };
  }

  async function boundedExit(running: (typeof children)[number], ms = 10_000) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        running.exit,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`process did not exit\n${running.logs()}`)), ms);
        }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }

  async function ready(running: ReturnType<typeof launch>, port: number) {
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      assert.equal(running.child.exitCode, null, running.logs());
      assert.equal(running.child.signalCode, null, running.logs());
      let response: Response | undefined;
      try {
        response = await fetch(`http://127.0.0.1:${port}/graphql`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ query: "{sessions{reachable}}" }),
          signal: AbortSignal.timeout(1_000),
        });
      } catch { /* listen 前は待つ */ }
      if (response) {
        const body = await response.json() as { data?: { sessions?: { reachable: boolean } }; errors?: unknown[] };
        assert.equal(response.ok, true, JSON.stringify(body));
        assert.equal(body.errors, undefined, JSON.stringify(body));
        assert.equal(typeof body.data?.sessions?.reachable, "boolean", JSON.stringify(body));
        return;
      }
      await pause(40);
    }
    throw new Error(`service did not become ready\n${running.logs()}`);
  }

  try {
    const firstPort = await freePort();
    let secondPort = await freePort();
    while (secondPort === firstPort) secondPort = await freePort();
    const firstConfig = join(state, "first.json");
    const secondConfig = join(state, "second.json");
    const firstLogDir = join(work, "first-logs");
    const secondLogDir = join(work, "second-logs");
    const config = (port: number, logDir: string) => JSON.stringify({
      projects: [], port, token, logDir, brokerUrl: broker.url,
      remoteControl: { claude: "/usr/bin/false", stopGraceMs: 800 },
    });
    writeFileSync(firstConfig, config(firstPort, firstLogDir));
    writeFileSync(secondConfig, config(secondPort, secondLogDir));
    const first = launch(firstConfig);
    await ready(first, firstPort);
    const unchanged = [firstConfig, secondConfig, agents, sentinel].map((path) => [path, readFileSync(path, "utf8")] as const);

    // port は空いていても、同じ state の 2 個目はログ作成・broker 接続より前に拒否する。
    const duplicate = launch(secondConfig);
    assert.equal((await boundedExit(duplicate)).code, 73, duplicate.logs());
    assert.match(duplicate.logs(), /state ディレクトリは使用中/);
    assert.equal(existsSync(secondLogDir), false, "拒否された Center はログ dir を作らない");
    for (const [path, contents] of unchanged) assert.equal(readFileSync(path, "utf8"), contents, path);
    await ready(first, firstPort);

    // 監督経由でも同じ state を拒否し、子の 73 を正常終了へ変換する。
    const supervisedDuplicate = launch(secondConfig, true);
    assert.equal((await boundedExit(supervisedDuplicate)).code, 0, supervisedDuplicate.logs());
    assert.match(supervisedDuplicate.logs(), /state ディレクトリは使用中/);
    assert.match(supervisedDuplicate.logs(), /code=73 signal=-; supervisor=0/);
    assert.equal(existsSync(secondLogDir), false);
    for (const [path, contents] of unchanged) assert.equal(readFileSync(path, "utf8"), contents, path);
    await ready(first, firstPort);

    first.child.kill("SIGTERM");
    assert.equal((await boundedExit(first)).code, 0, first.logs());
    const second = launch(secondConfig);
    await ready(second, secondPort);
    second.child.kill("SIGKILL");
    assert.equal((await boundedExit(second)).signal, "SIGKILL", second.logs());
    const recovered = launch(secondConfig);
    await ready(recovered, secondPort);
    recovered.child.kill("SIGTERM");
    assert.equal((await boundedExit(recovered)).code, 0, recovered.logs());

    // 実際の CLI で自己再実行・signal 転送・子の終了待ちを通す。
    const supervised = launch(secondConfig, true);
    await ready(supervised, secondPort);
    supervised.child.kill("SIGTERM");
    assert.equal((await boundedExit(supervised)).code, 0, supervised.logs());
    assert.match(supervised.logs(), /code=0 signal=-; supervisor=0/);
    // 監督の終了時には子も state lock を解放していることを確かめる。
    const afterSupervised = launch(secondConfig);
    await ready(afterSupervised, secondPort);
    afterSupervised.child.kill("SIGTERM");
    assert.equal((await boundedExit(afterSupervised)).code, 0, afterSupervised.logs());

    // 稼働後の例外を正常終了に丸めない。監督経由でも再起動対象の 1 を保持する。
    for (const fault of ["uncaughtException", "unhandledRejection"] as const) {
      for (const supervised of [false, true]) {
        const failing = launch(secondConfig, supervised, fault);
        await ready(failing, secondPort);
        failing.triggerFault();
        const ended = await boundedExit(failing);
        assert.equal(ended.signal, null, failing.logs());
        assert.equal(ended.code, 1, failing.logs());
        assert.match(failing.logs(), new RegExp(`service-smoke-injected-${fault}`));
        assert.match(failing.logs(), new RegExp(`終了開始: ${fault}`));
        if (supervised) assert.match(failing.logs(), /code=1 signal=-; supervisor=1/);
      }
    }
    // 異常終了の後にも state を再取得でき、通常の停止は引き続き 0 になる。
    const afterFaults = launch(secondConfig);
    await ready(afterFaults, secondPort);
    afterFaults.child.kill("SIGTERM");
    assert.equal((await boundedExit(afterFaults)).code, 0, afterFaults.logs());

    assert.equal(existsSync(shellMarker), false, "サービスは login shell を呼ばない");
    assert.equal(readFileSync(sentinel, "utf8"), "must not change\n");
    assert.ok(broker.connections() > 0, "起動した Center は偽 broker を使う");
    for (const running of children) assertNoHostBroker(running.logs(), "service smoke");
  } finally {
    // この test が起こした process のみを止め、終了を待ってから一時領域を消す。
    for (const running of children) {
      if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill("SIGKILL");
    }
    try {
      await Promise.all(children.map((running) => boundedExit(running)));
    } finally {
      await broker.close();
    }
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
