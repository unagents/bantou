import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core.js";
import { createInputLock, INPUT_LOCK_TIMEOUT_MS, type InputLockTimers } from "../src/input-lock.js";

/** 時計の差し替え。advance で進めた分だけ、期限の来た物を呼ぶ。 */
function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: InputLockTimers = {
    set: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h) => void pending.delete(h as number),
  };
  return {
    timers,
    count: () => pending.size,
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...pending]) {
        if (t.at <= now) {
          pending.delete(id);
          t.fn();
        }
      }
    },
  };
}

function make() {
  const clock = fakeTimers();
  const logs: string[] = [];
  const changes: string[] = [];
  const lock = createInputLock({ log: (m) => logs.push(m), onChange: (n, l) => changes.push(`${n}:${l}`), timers: clock.timers });
  return { lock, clock, logs, changes };
}

test("lock / unlock は冪等。変わった時だけ onChange と log が 1 行ずつ", () => {
  const { lock, logs, changes } = make();
  assert.equal(lock.isLocked("a"), false);
  lock.unlock("a", "released"); // 止まっていない: 何もしない
  assert.deepEqual([logs.length, changes.length], [0, 0]);
  lock.lock("a");
  lock.lock("a");
  assert.equal(lock.isLocked("a"), true);
  assert.equal(lock.isLocked("b"), false);
  lock.unlock("a", "exited");
  lock.unlock("a", "exited");
  assert.equal(lock.isLocked("a"), false);
  assert.deepEqual(changes, ["a:true", "a:false"]);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /reason=exited/);
});

test("60 秒たつと解ける（定数 1 つ）。それ以前は解けない", () => {
  const { lock, clock, logs } = make();
  assert.equal(INPUT_LOCK_TIMEOUT_MS, 60_000);
  lock.lock("a");
  clock.advance(59_999);
  assert.equal(lock.isLocked("a"), true);
  clock.advance(1);
  assert.equal(lock.isLocked("a"), false);
  assert.match(logs.at(-1)!, /reason=timeout/);
});

test("解けば timer も消える。lock の重ね掛けは 60 秒を延ばさない", () => {
  const { lock, clock } = make();
  lock.lock("a");
  clock.advance(30_000);
  lock.lock("a");
  assert.equal(clock.count(), 1);
  clock.advance(30_000);
  assert.equal(lock.isLocked("a"), false);
  lock.lock("b");
  lock.unlock("b", "stopped");
  assert.equal(clock.count(), 0);
});

test("rearm は止まっている時だけ、60 秒を数え直す", () => {
  const { lock, clock } = make();
  lock.rearm("a"); // 止まっていない: 何もしない
  assert.equal(lock.isLocked("a"), false);
  assert.equal(clock.count(), 0);
  lock.lock("a");
  clock.advance(50_000);
  lock.rearm("a");
  clock.advance(50_000);
  assert.equal(lock.isLocked("a"), true);
  clock.advance(10_000);
  assert.equal(lock.isLocked("a"), false);
});

test("log に入力の中身は出ない（session 名と理由だけ）", () => {
  const { lock, logs } = make();
  lock.lock("a");
  lock.unlock("a", "login");
  assert.deepEqual(logs, ["入力を停止: session=a", "入力の停止を解除: session=a reason=login"]);
});

test("core: 停止中は利用者の入力を届けない。解ければ届く。center 自身の入力（input）は停止中も届く", () => {
  const { lock } = make();
  const core = createCore({ inputLocked: lock.isLocked });
  const got: string[] = [];
  assert.equal(core.userInput("s", Buffer.from("x")), "not_running");
  core.register("s");
  assert.equal(core.userInput("s", Buffer.from("x")), "not_running");
  core.attach("s", { input: (d) => got.push(d.toString()), resize: () => {} });
  lock.lock("s");
  assert.equal(core.userInput("s", Buffer.from("x")), "locked");
  assert.equal(core.input("s", Buffer.from("center")), true);
  assert.deepEqual(got, ["center"]);
  lock.unlock("s", "released");
  assert.equal(core.userInput("s", Buffer.from("x")), "ok");
  assert.deepEqual(got, ["center", "x"]);
});

test("core: 停止中でも、自動応答の列は通り、文字・Enter・Esc・矢印・貼り付けは通らない。混ざっていれば自動応答の部分だけ", () => {
  const { lock } = make();
  const core = createCore({ inputLocked: lock.isLocked });
  const got: string[] = [];
  core.register("s");
  core.attach("s", { input: (d) => got.push(d.toString("latin1")), resize: () => {} });
  lock.lock("s");
  for (const blocked of ["a", "abc", "\r", "\x1b", "\x1b[A", "\x1b[200~paste\x1b[201~", "\x1b[200~\x1b[I\x1b[201~"]) {
    assert.equal(core.userInput("s", Buffer.from(blocked, "latin1")), "locked", JSON.stringify(blocked));
  }
  assert.deepEqual(got, []);
  for (const reply of ["\x1b[?62;22c", "\x1b[12;40R", "\x1b[?2004;2$y", "\x1b[?0u", "\x1bP>|xterm\x1b\\", "\x1b]11;rgb:0000/0000/0000\x07", "\x1b[I", "\x1b[O"]) {
    assert.equal(core.userInput("s", Buffer.from(reply, "latin1")), "ok", JSON.stringify(reply));
  }
  assert.equal(got.length, 8);
  got.length = 0;
  assert.equal(core.userInput("s", Buffer.from("hi\x1b[?62;22c\r\x1b[I", "latin1")), "ok");
  assert.deepEqual(got, ["\x1b[?62;22c\x1b[I"]);
});
