/** 子の stdin へ書く口（src/runtime/process/child-stdin.ts）の test。node と bun で同じ答えになる事を見る。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createChildStdin } from "../../src/runtime/process/index.ts";
import { waitDeadSync } from "../support/wait-dead.ts";

/** 子を起こし、最初の出力（ready）まで待つ。 */
async function start(code: string) {
  const child: ChildProcess = spawn(process.execPath, ["-e", `${code}; process.stdout.write("ready\\n");`], { stdio: ["pipe", "pipe", "ignore"], detached: true });
  const broken: string[] = [];
  const stdin = createChildStdin(child, (c) => broken.push(c));
  const closed = once(child, "close");
  await once(child.stdout!, "data");
  const kill = async () => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      /* 終わっている */
    }
    await closed;
  };
  return { child, stdin, broken, closed, kill };
}

const ALIVE = "setInterval(() => {}, 1000)";

test("child-stdin: 子が stdin だけを閉じた → 最初の write から false、onBroken は 1 回", async () => {
  for (const size of [10, 5_000, 200_000]) {
    const c = await start(`require("node:fs").closeSync(0); ${ALIVE}`);
    const wrote = [c.stdin.write("x".repeat(size) + "\n"), c.stdin.write("y\n")];
    const open = c.stdin.open;
    c.stdin.end();
    await c.kill();
    assert.deepEqual(wrote, [false, false], `${size} byte`);
    assert.equal(open, false);
    assert.deepEqual(c.broken, ["EPIPE"]);
  }
});

test("child-stdin: 子が自分で終わった → exit の知らせの前でも false", async () => {
  const c = await start("setTimeout(() => process.exit(0), 20)");
  waitDeadSync(c.child.pid!);
  const wrote = c.stdin.write("x\n");
  await c.closed;
  assert.equal(wrote, false);
  assert.equal(c.stdin.write("x\n"), false);
});

test("child-stdin: 子が group ごと殺された → exit の知らせの前でも false", async () => {
  const c = await start(ALIVE);
  process.kill(-c.child.pid!, "SIGKILL");
  waitDeadSync(c.child.pid!);
  const wrote = c.stdin.write("x\n");
  await c.closed;
  assert.equal(wrote, false);
  assert.equal(c.stdin.write("x\n"), false);
});

test("child-stdin: 読まない子に溜めた行は、子が死ねば onBroken で分かり、以後は false（未処理の拒否を残さない）", async () => {
  const c = await start(ALIVE);
  const wrote = [c.stdin.write("x".repeat(3_000_000) + "\n"), c.stdin.write("y\n")];
  await c.kill();
  assert.deepEqual(wrote, [true, true], "列に入った時点では失敗と分からない");
  assert.equal(c.stdin.write("z\n"), false);
  c.stdin.end();
});
