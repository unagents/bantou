/** 子の stdin へ書く口（src/runtime/process/child-stdin.ts）の test。node と bun で同じ答えになる事を見る。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createChildStdin } from "../../src/runtime/process/index.ts";
import { stdinPipeOf, waitDeadSync } from "../support/wait-dead.ts";

/** 子を起こし、最初の出力（ready）まで待つ。 */
async function start(code: string) {
  const child: ChildProcess = spawn(process.execPath, ["-e", `${code}; process.stdout.write("ready\\n");`], { stdio: ["pipe", "pipe", "ignore"], detached: true });
  const broken: string[] = [];
  const stdin = createChildStdin(child, (c) => broken.push(c));
  const closed = once(child, "close");
  const eof = once(child.stdout!, "end");
  await once(child.stdout!, "data");
  const pipe = stdinPipeOf(child.pid!);
  const kill = async () => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      /* 終わっている */
    }
    await closed;
  };
  /** 子が終わり、口が閉じた事を OS の側で確かめる（子の stdout の EOF + 全 thread の終了 + stdin の読み側を持つ process が無い事）。固定の時間は待たない。 */
  const dead = async () => {
    await eof;
    waitDeadSync(child.pid!, 5000, pipe);
  };
  return { child, stdin, broken, closed, kill, dead };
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
  await c.dead();
  const wrote = c.stdin.write("x\n");
  await c.closed;
  assert.equal(wrote, false);
  assert.equal(c.stdin.write("x\n"), false);
});

test("child-stdin: 子が group ごと殺された → exit の知らせの前でも false", async () => {
  const c = await start(ALIVE);
  process.kill(-c.child.pid!, "SIGKILL");
  await c.dead();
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

// ---- 守りの test: 差し替えた口で、外すと assert で落ちる形 ----
import { EventEmitter } from "node:events";
import { HEAD_BYTES, resetNoSinkWarning } from "../../src/runtime/process/index.ts";

/** 書いた物を記録する偽の stdin。flush の返し方は mode で決める。 */
function fake(mode: "ok" | "throw-first" | "reject" | "write-throw-second") {
  const written: number[] = [];
  const stdin = Object.assign(new EventEmitter(), {
    writable: true,
    errored: null,
    write(b: Buffer) {
      if (mode === "write-throw-second" && written.length === 1) throw Object.assign(new Error("EPIPE"), { code: "EPIPE" });
      written.push(b.length);
      return true;
    },
    destroy() {
      stdin.writable = false;
    },
    end() {},
  });
  const sink = {
    flush: () => {
      if (mode === "throw-first") throw Object.assign(new Error("EPIPE"), { code: "EPIPE" });
      if (mode === "reject") return Promise.reject(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
      return 0;
    },
  };
  const child = Object.assign(new EventEmitter(), { stdin });
  return { stdin, written, sink, child };
}

test("child-stdin(守り): 大きい行は先頭 HEAD_BYTES だけ先に書き、flush が投げたら残りを書かず false、以後も false", () => {
  const f = fake("throw-first");
  const broken: string[] = [];
  const s = createChildStdin(f.child as never, (c) => broken.push(c), { sinkOf: () => f.sink });
  assert.equal(s.write("x".repeat(100_000) + "\n"), false);
  assert.deepEqual(f.written, [HEAD_BYTES], "先頭だけを書き、残りは書かない");
  assert.equal(s.write("y\n"), false);
  assert.deepEqual(broken, ["EPIPE"]);
});

test("child-stdin(守り): 先頭が通り、残りの書き込みが投げたら、その行は false で以後の send も false", () => {
  const f = fake("write-throw-second");
  const s = createChildStdin(f.child as never, undefined, { sinkOf: () => f.sink });
  assert.equal(s.write("x".repeat(100_000) + "\n"), false);
  assert.equal(s.write("y\n"), false);
  assert.deepEqual(f.written, [HEAD_BYTES]);
});

test("child-stdin(守り): flush の Promise が後で rejected → onBroken が 1 回呼ばれ、以後は false（未処理の拒否を出さない）", async () => {
  const f = fake("reject");
  const broken: string[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  const s = createChildStdin(f.child as never, (c) => broken.push(c), { sinkOf: () => f.sink });
  assert.equal(s.write("x\n"), true, "Promise の間は失敗と分からないので true");
  await new Promise((r) => setTimeout(r, 30));
  process.off("unhandledRejection", onUnhandled);
  assert.deepEqual(broken, ["EPIPE"]);
  assert.deepEqual(unhandled, []);
  assert.equal(s.write("y\n"), false);
});

test("child-stdin(守り): 子の exit / close で閉じた事にする（stream の状態が writable のままでも false）", () => {
  for (const ev of ["exit", "close"]) {
    const f = fake("ok");
    const s = createChildStdin(f.child as never, undefined, { sinkOf: () => f.sink });
    assert.equal(s.write("x\n"), true);
    f.child.emit(ev);
    assert.equal(s.open, false, ev);
    assert.equal(s.write("y\n"), false, ev);
  }
});

test("child-stdin(守り): 口を引けない時は log を 1 回だけ出し、動きは今までどおり（書けて true）", () => {
  resetNoSinkWarning();
  const logs: string[] = [];
  for (let i = 0; i < 3; i++) {
    const f = fake("ok");
    const s = createChildStdin(f.child as never, undefined, { sinkOf: () => undefined, warn: (m) => logs.push(m) });
    assert.equal(s.write("x".repeat(10_000) + "\n"), true);
    assert.deepEqual(f.written, [10_001], "分割せず 1 回で書く");
  }
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /見分けられない/);
});
