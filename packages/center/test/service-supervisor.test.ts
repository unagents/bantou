import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { test } from "node:test";
import { superviseService, supervisorExitCode } from "../src/service-supervisor.js";

function fixture() {
  const child = new EventEmitter();
  const signals: string[] = [];
  let listener: ((signal: "SIGTERM" | "SIGINT") => void) | undefined;
  let starts = 0;
  let unsubscribed = 0;
  const logs: string[] = [];
  const result = superviseService({
    start: () => {
      starts++;
      return Object.assign(child, { kill: (signal: string) => { signals.push(signal); return true; } }) as unknown as ChildProcess;
    },
    onSignal: (fn) => { listener = fn; return () => { unsubscribed++; listener = undefined; }; },
    log: (line) => logs.push(line),
  });
  return { child, signals, result, logs, stop: (signal: "SIGTERM" | "SIGINT") => listener?.(signal), starts: () => starts, unsubscribed: () => unsubscribed };
}

test("監督は恒久エラーと正常停止だけを 0 にし、異常終了は再起動対象にする", () => {
  for (const code of [0, 2, 73, 78]) assert.equal(supervisorExitCode(code, false), 0);
  for (const code of [null, 1, 3, 74, 127]) assert.equal(supervisorExitCode(code, false), 1);
  for (const code of [null, 0, 1, 73, 78]) assert.equal(supervisorExitCode(code, true), 0);
});

test("子は一度だけ起動し、恒久エラー後に内部で再試行しない", async () => {
  for (const code of [0, 2, 73, 78, 1, null]) {
    const f = fixture();
    f.child.emit("close", code, code === null ? "SIGKILL" : null);
    assert.equal(await f.result, supervisorExitCode(code, false));
    assert.equal(f.starts(), 1);
    assert.equal(f.unsubscribed(), 1);
  }
});

test("停止は自分の子へ転送し、子の close まで待って正常終了する", async () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const f = fixture();
    let done = false;
    void f.result.then(() => { done = true; });
    f.stop(signal);
    await Promise.resolve();
    assert.equal(done, false);
    assert.deepEqual(f.signals, [signal]);
    f.child.emit("close", null, signal);
    assert.equal(await f.result, 0);
    assert.equal(f.unsubscribed(), 1);
    f.stop(signal);
    assert.deepEqual(f.signals, [signal]);
  }
});

test("実行ファイル不在と権限不備は恒久エラー。その他の spawn エラーは異常終了", async () => {
  for (const code of ["ENOENT", "EACCES", "ENOMEM"]) {
    const f = fixture();
    let done = false;
    void f.result.then(() => { done = true; });
    f.child.emit("error", Object.assign(new Error("spawn failed"), { code }));
    await Promise.resolve();
    assert.equal(done, false, "error だけでは子の終了とみなさない");
    assert.equal(f.unsubscribed(), 0);
    f.child.emit("close", -2, null);
    assert.equal(await f.result, code === "ENOMEM" ? 1 : 0);
    assert.equal(f.unsubscribed(), 1);
  }
});

test("同期的な spawn 失敗でも停止ハンドラを解除する", async () => {
  let unsubscribed = 0;
  const result = await superviseService({
    start: () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
    onSignal: () => () => { unsubscribed++; },
    log: () => {},
  });
  assert.equal(result, 0);
  assert.equal(unsubscribed, 1);
});
