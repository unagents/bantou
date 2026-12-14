/**
 * 1 session = 1 process（src/conversation/process-guard.ts、計画の単位 B8）の test。
 * 本物の claude は起こさない。残った process は偽の process（node、argv に stream-json）で作り、pid で扱う。
 * 一時の dir は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createProcessGuard, lockFileIn, type GuardClaim, type GuardRefusal } from "../src/conversation/process-guard.js";
import { isPidAlive } from "../src/agents/claude/reap.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-process-guard-"));
const children: ChildProcess[] = [];
after(() => {
  for (const c of children) if (c.pid !== undefined && c.exitCode === null && c.signalCode === null) process.kill(c.pid, "SIGKILL");
  rmSync(ROOT, { recursive: true, force: true });
});

let n = 0;
const newGuard = (extra: Partial<Parameters<typeof createProcessGuard>[0]> = {}) => {
  const base = join(ROOT, `g${++n}`);
  return { base, guard: createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)), graceMs: 1000, pollMs: 20, ...extra }) };
};

const isClaim = (r: GuardClaim | GuardRefusal): r is GuardClaim => r.ok;

/** 偽の「残った stream の claude」。ignoreTerm なら SIGTERM を無視する。 */
function fakeStream(ignoreTerm = false): Promise<ChildProcess> {
  const code = `${ignoreTerm ? "process.on('SIGTERM',()=>{});" : ""}process.stdout.write('up\\n');setInterval(()=>{},1000)`;
  const c = spawn(process.execPath, ["-e", code, "--", "--input-format", "stream-json"], { stdio: ["ignore", "pipe", "ignore"] });
  children.push(c);
  return new Promise((resolve) => c.stdout!.once("data", () => resolve(c)));
}

const exited = (c: ChildProcess) =>
  c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise<void>((r) => c.once("exit", () => r()));

test("同じ session の 2 回目の起動は断られ、別の session は取れる", () => {
  const { guard } = newGuard();
  const a = guard.claim("s1");
  assert.equal(a.ok, true);
  assert.deepEqual(guard.claim("s1"), { ok: false, reason: "running" });
  const b = guard.claim("s2");
  assert.equal(b.ok, true);
  assert.equal(guard.isRunning("s1"), true);
  if (isClaim(a)) a.release();
  if (isClaim(b)) b.release();
});

test("止めた（release）後は起動でき、lock は消える", () => {
  const { base, guard } = newGuard();
  const a = guard.claim("s1");
  assert.ok(isClaim(a));
  a.attach(4242, "sess-uuid");
  const lock = guard.readLock("s1");
  assert.equal(lock?.pid, 4242);
  assert.equal(lock?.sessionId, "sess-uuid");
  assert.equal(lock?.centerPid, process.pid);
  assert.equal(typeof lock?.startedAt, "number");
  a.release();
  a.release();
  assert.equal(existsSync(lockFileIn(join(base, "s1"))), false);
  assert.equal(guard.isRunning("s1"), false);
  const b = guard.claim("s1");
  assert.equal(b.ok, true);
  if (isClaim(b)) b.release();
});

test("別の center（別の guard）が生きた pid で持つ lock は断り、死んだ pid の lock は消して取る", async () => {
  const { base, guard } = newGuard();
  const live = await fakeStream();
  const a = guard.claim("s1");
  assert.ok(isClaim(a));
  a.attach(live.pid!);
  // 同じ置き場を見る別の center（map は空）
  const g2 = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)), selfPid: 999999 });
  assert.deepEqual(g2.claim("s1"), { ok: false, reason: "locked", pid: live.pid });
  live.kill("SIGKILL");
  await exited(live);
  const r = g2.claim("s1");
  assert.equal(r.ok, true);
  if (isClaim(r)) r.release();
  a.release();
});

test("center の起動時: 残った lock の pid が生きていれば止めて lock を消す", async () => {
  const { base, guard } = newGuard();
  const live = await fakeStream();
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 999999, pid: live.pid, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "reaped");
  await exited(live);
  assert.equal(live.signalCode, "SIGTERM");
  assert.equal(existsSync(lockFileIn(join(base, "s1"))), false);
  assert.equal(guard.claim("s1").ok, true);
});

test("center の起動時: SIGTERM を聞かない残りは grace の後に SIGKILL", async () => {
  const { base, guard } = newGuard({ graceMs: 200 });
  const live = await fakeStream(true);
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 999999, pid: live.pid, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "reaped");
  await exited(live);
  assert.equal(live.signalCode, "SIGKILL");
});

test("center の起動時: 残った lock の pid が死んでいれば lock を消すだけ（signal を送らない）", async () => {
  const sent: number[] = [];
  const { base, guard } = newGuard({ kill: (pid) => void sent.push(pid) });
  const dead = await fakeStream();
  dead.kill("SIGKILL");
  await exited(dead);
  assert.equal(isPidAlive(dead.pid!), false);
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 999999, pid: dead.pid, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "removed");
  assert.deepEqual(sent, []);
  assert.equal(existsSync(lockFileIn(join(base, "s1"))), false);
  assert.equal(await guard.reapStale("s1"), "none");
});

test("center の起動時: pid が使い回されて stream の claude でなければ signal を送らず lock を消す", async () => {
  const sent: number[] = [];
  const { base, guard } = newGuard({ kill: (pid) => void sent.push(pid), isAlive: (p) => p === 777, list: async () => [{ pid: 777, ppid: 1, pgid: 777, command: "/usr/bin/vim notes.txt" }] });
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 999999, pid: 777, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "removed");
  assert.deepEqual(sent, []);
});

test("center の起動時: lock の centerPid が自分でなく生きていれば、その claude を止めない（kept）", async () => {
  const sent: number[] = [];
  const { base, guard } = newGuard({ kill: (pid) => void sent.push(pid), isAlive: () => true, list: async () => [{ pid: 777, ppid: 1, pgid: 777, command: "claude --input-format stream-json" }] });
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 4242, pid: 777, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "kept");
  assert.deepEqual(sent, []);
  assert.equal(existsSync(lockFileIn(join(base, "s1"))), true);
});

test("center の起動時: 残りの pid が group の leader なら group（-pid）へ signal を送る", async () => {
  const sent: number[] = [];
  let alive = true;
  const { base, guard } = newGuard({
    kill: (pid) => {
      sent.push(pid);
      alive = false;
    },
    isAlive: (p) => p === 777 && alive,
    list: async () => [{ pid: 777, ppid: 1, pgid: 777, command: "claude --input-format stream-json" }],
  });
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(lockFileIn(join(base, "s1")), JSON.stringify({ v: 1, centerPid: 999999, pid: 777, startedAt: 1, sessionId: null }));
  assert.equal(await guard.reapStale("s1"), "reaped");
  assert.deepEqual(sent, [-777]);
});

test("死んだ lock を消す直前に別の center が書き換えていれば、その新しい lock を消さない", () => {
  const { base } = newGuard();
  const path = lockFileIn(join(base, "s1"));
  mkdirSync(join(base, "s1"), { recursive: true });
  writeFileSync(path, JSON.stringify({ v: 1, centerPid: 999999, pid: 888, startedAt: 1, sessionId: null }));
  // 読んだ後・消す前の書き換えを、読み直しの時に起こす
  let reads = 0;
  const g2 = createProcessGuard({
    lockPath: () => {
      if (++reads === 2) writeFileSync(path, JSON.stringify({ v: 1, centerPid: 5555, pid: null, startedAt: 2, sessionId: null }));
      return path;
    },
    isAlive: (p) => p === 5555,
  });
  const r = g2.claim("s1");
  assert.equal(r.ok, false);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).centerPid, 5555);
});

test("lock file は本人だけ読み書きできる（0600）", { skip: process.platform === "win32" }, () => {
  const { base, guard } = newGuard();
  const a = guard.claim("s1");
  assert.ok(isClaim(a));
  const path = lockFileIn(join(base, "s1"));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  a.attach(4242);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  a.release();
});
