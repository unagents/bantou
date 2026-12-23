import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acquireStateLock, StateLockError } from "../src/state-lock.js";
import { testTmp } from "./helpers/test-tmp.js";

// Linux の排他（flock(2)、bun:ffi）。この test 自体は Node で動くので、取得は全て Bun の子 process で行う。
// Darwin の分岐は state-lock.test.ts が見る。
const moduleUrl = new URL("../src/state-lock.ts", import.meta.url).href;
const packageDir = fileURLToPath(new URL("..", import.meta.url));
const linux = process.platform === "linux";
const env = { PATH: process.env.PATH, HOME: process.env.HOME };

type Held = { child: ChildProcess; ready: Promise<void>; exit: Promise<{ code: number | null; signal: string | null }>; logs: () => string };

/** Bun の子が state を取り、LOCKED を出して持ち続ける。withChild なら sleep の孫を起こして CHILD <pid> を出す。 */
function hold(state: string, withChild = false): Held {
  const source = `import { acquireStateLock } from ${JSON.stringify(moduleUrl)};
import { spawn } from 'node:child_process';
const lock = acquireStateLock(${JSON.stringify(state)});
if (${withChild}) { const c = spawn('sleep', ['30'], { stdio: 'ignore', detached: true }); c.unref(); process.stdout.write('CHILD ' + c.pid + '\\n'); }
const timer = setInterval(() => {}, 1000);
process.once('SIGTERM', () => { lock.release(); lock.release(); clearInterval(timer); process.exit(0); });
process.stdout.write('LOCKED\\n');`;
  const child = spawn("bun", ["--eval", source], { cwd: packageDir, env, stdio: ["ignore", "pipe", "pipe"] });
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

async function terminate(h: Held, signal: "SIGTERM" | "SIGKILL"): Promise<{ code: number | null; signal: string | null }> {
  if (h.child.exitCode === null && h.child.signalCode === null) h.child.kill(signal);
  return await h.exit;
}

/** Bun の別 process で 1 回取って放す。"OK" か "ERR <kind>"。 */
function attempt(state: string): string {
  const source = `import { acquireStateLock } from ${JSON.stringify(moduleUrl)};
try { const l = acquireStateLock(${JSON.stringify(state)}); l.release(); process.stdout.write('OK'); }
catch (e) { process.stdout.write('ERR ' + (e && e.kind)); }`;
  const r = spawnSync("bun", ["--eval", source], { cwd: packageDir, env, encoding: "utf8", timeout: 15_000 });
  return r.error ? `SPAWN ${r.error.message}` : `${r.stdout}`.trim() || `EMPTY ${r.stderr}`;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test("Linux/bun: 別 process の同一 state を拒否、別 state 許可、正常停止と SIGKILL 後に再取得", { skip: !linux, timeout: 60_000 }, async () => {
  const work = mkdtempSync(join(testTmp(), "state-lock-linux-"));
  const state = join(work, "state");
  const other = join(work, "other");
  mkdirSync(state); mkdirSync(other);
  writeFileSync(join(state, "sentinel"), "unchanged");
  const held: Held[] = [];
  try {
    const first = hold(state); held.push(first);
    await first.ready;
    assert.equal(attempt(state), "ERR busy", first.logs());
    assert.equal(attempt(other), "OK");
    assert.equal((await terminate(first, "SIGTERM")).code, 0);
    assert.equal(attempt(state), "OK", "正常停止の後は取れる");
    const second = hold(state); held.push(second);
    await second.ready;
    assert.equal(attempt(state), "ERR busy");
    assert.equal((await terminate(second, "SIGKILL")).signal, "SIGKILL");
    assert.equal(attempt(state), "OK", "強制停止の後は取れる");
    // lock 用の file は作らない
    assert.deepEqual(readdirSync(state), ["sentinel"]);
    assert.equal(readFileSync(join(state, "sentinel"), "utf8"), "unchanged");
  } finally {
    await Promise.all(held.map((h) => terminate(h, "SIGKILL")));
    rmSync(work, { recursive: true, force: true });
  }
});

test("Linux/bun: 子へ lock fd を継承しない（親が SIGKILL で落ち、子が生きていても再取得できる）", { skip: !linux, timeout: 60_000 }, async () => {
  const work = mkdtempSync(join(testTmp(), "state-lock-linux-"));
  const state = join(work, "state"); mkdirSync(state);
  const parent = hold(state, true);
  let childPid = 0;
  try {
    await parent.ready;
    childPid = Number(/CHILD (\d+)/.exec(parent.logs())?.[1] ?? 0);
    assert.ok(childPid > 0, parent.logs());
    assert.equal((await terminate(parent, "SIGKILL")).signal, "SIGKILL");
    assert.ok(alive(childPid), "子は生きている");
    assert.equal(attempt(state), "OK");
  } finally {
    await terminate(parent, "SIGKILL");
    if (childPid > 0 && alive(childPid)) process.kill(childPid, "SIGKILL");
    rmSync(work, { recursive: true, force: true });
  }
});

test("Linux/bun: symlink・無い dir・file は invalid", { skip: !linux, timeout: 60_000 }, () => {
  const work = mkdtempSync(join(testTmp(), "state-lock-linux-"));
  try {
    const state = join(work, "state"); mkdirSync(state);
    writeFileSync(join(state, "sentinel"), "unchanged");
    symlinkSync(state, join(work, "alias"));
    for (const path of [join(work, "alias"), join(work, "missing"), join(state, "sentinel")]) {
      assert.equal(attempt(path), "ERR invalid", path);
    }
    assert.equal(readFileSync(join(state, "sentinel"), "utf8"), "unchanged");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// Node には flock(2) を呼ぶ手段が無い。排他を外して起動せず invalid(78) にし、state の中身を変えない。
test("Linux/node: 排他を取れないので invalid で拒否し、state の中身を変えない", { skip: !linux }, () => {
  const state = mkdtempSync(join(testTmp(), "state-lock-linux-"));
  try {
    writeFileSync(join(state, "agents.json"), "keep");
    assert.throws(() => acquireStateLock(state), (e) => e instanceof StateLockError && e.kind === "invalid");
    assert.equal(readFileSync(join(state, "agents.json"), "utf8"), "keep");
    assert.deepEqual(readdirSync(state), ["agents.json"]);
  } finally { rmSync(state, { recursive: true, force: true }); }
});
