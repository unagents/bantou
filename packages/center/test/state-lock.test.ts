import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acquireStateLock, StateLockError } from "../src/state-lock.js";
import { startupFailureExitCode } from "../src/service-mode.js";
import { testTmp } from "./helpers/test-tmp.js";

const moduleUrl = new URL("../src/state-lock.ts", import.meta.url).href;
const packageDir = fileURLToPath(new URL("..", import.meta.url));
const darwin = process.platform === "darwin";

function temporary(): string {
  return mkdtempSync(join(testTmp(), "state-lock-"));
}

function launch(runtime: "node" | "bun", state: string): { child: ChildProcess; ready: Promise<void>; exit: Promise<{ code: number | null; signal: string | null }>; logs: () => string } {
  const source = `import { acquireStateLock } from ${JSON.stringify(moduleUrl)};
const lock = acquireStateLock(${JSON.stringify(state)});
const timer = setInterval(() => {}, 1000);
process.once('SIGTERM', () => { lock.release(); lock.release(); clearInterval(timer); process.exit(0); });
// LOCKED は SIGTERM の受け口を付けた後に出す（先に出すと、親の SIGTERM が受け口より先に届き、signal で終わる回が在った）
process.stdout.write('LOCKED\\n');`;
  const args = runtime === "node" ? ["--import", "tsx", "--input-type=module", "-e", source] : ["--eval", source];
  const child = spawn(runtime, args, { cwd: packageDir, env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const exit = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`lock child timeout: ${output}`)), 10_000);
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("LOCKED\n")) { clearTimeout(timer); resolve(); }
    };
    child.stdout!.on("data", collect);
    child.stderr!.on("data", collect);
    child.once("error", (e) => { clearTimeout(timer); reject(e); });
    child.once("exit", () => { clearTimeout(timer); reject(new Error(`lock child exited before ready: ${output}`)); });
  });
  return { child, ready, exit, logs: () => output };
}

async function terminate(c: ReturnType<typeof launch>, signal: "SIGTERM" | "SIGKILL"): Promise<{ code: number | null; signal: string | null }> {
  if (c.child.exitCode === null && c.child.signalCode === null) c.child.kill(signal);
  return await c.exit;
}

test("state 排他の終了分類は全モードで busy=73 / invalid=78", () => {
  for (const args of [{}, { service: true }, { port: 7999 }]) {
    assert.equal(startupFailureExitCode(new StateLockError("busy", "busy"), args), 73);
    assert.equal(startupFailureExitCode(new StateLockError("invalid", "invalid"), args), 78);
  }
});

test("存在しない state と symlink を拒否し、内容を変更しない", () => {
  const work = temporary();
  try {
    const state = join(work, "state");
    mkdirSync(state);
    writeFileSync(join(state, "sentinel"), "unchanged");
    const alias = join(work, "alias");
    symlinkSync(state, alias);
    for (const path of [join(work, "missing"), alias, join(state, "sentinel")]) {
      assert.throws(() => acquireStateLock(path), (e: unknown) => e instanceof StateLockError && e.kind === "invalid");
    }
    assert.equal(readFileSync(join(state, "sentinel"), "utf8"), "unchanged");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

for (const runtime of ["node", "bun"] as const) {
  test(`${runtime}: 別 process の同一 state を拒否、別 state 許可、正常停止と SIGKILL 後に再取得`, { skip: !darwin, timeout: 30_000 }, async () => {
    const work = temporary();
    const state = join(work, "state");
    const other = join(work, "other");
    mkdirSync(state); mkdirSync(other);
    const children: ReturnType<typeof launch>[] = [];
    try {
      const first = launch(runtime, state); children.push(first);
      await first.ready;
      assert.throws(() => acquireStateLock(state), (e: unknown) => e instanceof StateLockError && e.kind === "busy", first.logs());
      const independent = acquireStateLock(other);
      independent.release(); independent.release();
      assert.equal((await terminate(first, "SIGTERM")).code, 0);
      const second = launch(runtime, state); children.push(second);
      await second.ready;
      assert.equal((await terminate(second, "SIGKILL")).signal, "SIGKILL");
      const recovered = acquireStateLock(state);
      recovered.release();
    } finally {
      await Promise.all(children.map((c) => terminate(c, "SIGKILL")));
      rmSync(work, { recursive: true, force: true });
    }
  });
}

test("Darwin: exec した子へ lock fd を継承しない", { skip: !darwin, timeout: 15_000 }, async () => {
  const work = temporary();
  const state = join(work, "state"); mkdirSync(state);
  let child: ChildProcess | undefined;
  let lock: ReturnType<typeof acquireStateLock> | undefined;
  try {
    lock = acquireStateLock(state);
    child = spawn("/bin/sleep", ["10"], { stdio: "ignore" });
    await once(child, "spawn");
    lock.release();
    const next = acquireStateLock(state);
    next.release();
    assert.equal(child.exitCode, null, "子が生きていても再取得できる");
  } finally {
    lock?.release();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
    }
    rmSync(work, { recursive: true, force: true });
  }
});

// この test は Node で動く。Darwin 以外の Node では排他を取れない（Linux の flock は Bun だけ）ので、排他を外して起動せず invalid(78) にし、state の中身を変えない。
// Linux の別 process の busy(73)・SIGKILL 後の再取得は state-lock-linux.test.ts（Bun の子 process）が見る。
test("Darwin 以外の Node は排他を取れず invalid で拒否し、state の中身を変えない", { skip: darwin }, () => {
  const state = temporary();
  try {
    writeFileSync(join(state, "agents.json"), "keep");
    assert.throws(() => acquireStateLock(state), (e) => e instanceof StateLockError && e.kind === "invalid");
    assert.equal(readFileSync(join(state, "agents.json"), "utf8"), "keep");
  } finally { rmSync(state, { recursive: true, force: true }); }
});
