/** 子の stdin へ書く口（src/runtime/process/child-stdin.ts）の test。node と bun で同じ答えになる事を見る。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createChildStdin } from "../../src/runtime/process/index.ts";
import { sendUntilFalse, waitDeadSync } from "../support/wait-dead.ts";

/** 子を起こし、最初の出力（ready）まで待つ。 */
async function start(code: string) {
  const child: ChildProcess = spawn(process.execPath, ["-e", `${code}; process.stdout.write("ready\\n");`], { stdio: ["pipe", "pipe", "ignore"], detached: true });
  const broken: string[] = [];
  const stdin = createChildStdin(child, (c) => broken.push(c));
  const closed = once(child, "close");
  const eof = once(child.stdout!, "end");
  let out = "";
  child.stdout!.on("data", (b) => (out += b));
  while (!out.includes("ready")) await once(child.stdout!, "data");
  const kill = async () => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      /* 終わっている */
    }
    await closed;
  };
  /** 子が死んだ（stdout の EOF）まで待つ。ここから先は event loop を回さない。 */
  const dead = async () => {
    await eof;
    waitDeadSync(child.pid!);
  };
  /**
   * 子が死んだ後、event loop を回さずに送信を繰り返し、2 秒までに false に替わる事。替わった後は続けて 5 回送っても false のまま。
   * 始めの何回かが true でもよい（OS が子の入力口を閉じるまでの間。製品の限界）。その間に exit の知らせは届いていない。
   */
  const sendAfterDeath = (send: () => boolean = () => stdin.write("x\n")) => {
    const r = sendUntilFalse(send);
    for (let i = 0; i < 5; i++) assert.equal(send(), false, `false に替わった後の ${i + 1} 回目`);
    assert.equal(child.exitCode, null, "exit の知らせはまだ");
    assert.equal(child.signalCode, null, "exit の知らせはまだ");
    return r;
  };
  return { child, stdin, broken, closed, kill, dead, sendAfterDeath, out: () => out };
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
  c.sendAfterDeath();
  await c.closed;
  assert.equal(c.stdin.write("x\n"), false);
});

test("child-stdin: 子が group ごと殺された → exit の知らせの前でも false", async () => {
  const c = await start(ALIVE);
  process.kill(-c.child.pid!, "SIGKILL");
  await c.dead();
  c.sendAfterDeath();
  await c.closed;
  assert.equal(c.stdin.write("x\n"), false);
});

test("child-stdin: 子の stdin を受け継いだ孫が残る間は true のまま、孫が終われば（口が閉じた後に）false に替わる", async () => {
  const c = await start(
    `const g = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["inherit", "ignore", "ignore"] }); g.unref(); process.stdout.write("g" + g.pid + "\\n"); setTimeout(() => process.exit(0), 20)`,
  );
  const gpid = Number(/g(\d+)/.exec(c.out())![1]);
  try {
    await c.dead();
    // 孫が読み側を持つ間は、子が死んでいても送れる（口はまだ閉じていない）
    for (let i = 0; i < 5; i++) assert.equal(c.stdin.write("x\n"), true, `孫が残る間の ${i + 1} 回目`);
    process.kill(gpid, "SIGKILL"); // 孫を合図で終わらせる（固定の時間は待たない）
    waitDeadSync(gpid); // 孫が生きている間に書き続けると列に溜まるだけなので、死ぬまで書かずに待つ
    c.sendAfterDeath();
  } finally {
    try {
      process.kill(gpid, "SIGKILL");
    } catch {
      /* 終わっている */
    }
    await c.closed;
  }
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

test("child-stdin: 製品の最大の 1 行（画像 20 MB を base64 にした約 27 MB）を、少し遅れて読む子へ送れる（壊れた扱いにしない）", async () => {
  const code = `let n = 0; setTimeout(() => { process.stdin.on("data", (b) => { n += b.length; if (n >= 27_000_001) process.stdout.write("got\\n"); }); }, 300)`;
  const c = await start(code);
  const line = "x".repeat(27_000_000) + "\n";
  assert.equal(c.stdin.write(line), true);
  assert.equal(c.stdin.open, true);
  assert.deepEqual(c.broken, []);
  while (!c.out().includes("got")) await once(c.child.stdout!, "data");
  assert.equal(c.stdin.write("y\n"), true);
  c.stdin.end();
  await c.kill();
  assert.deepEqual(c.broken, []);
});
