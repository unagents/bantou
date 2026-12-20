import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import { isGroupAlive, killGroup, LineSplitter, parsePs, withoutClaudeParentMarkers, CLAUDE_PARENT_SESSION_ENV_NAMES } from "../../src/runtime/process/index.ts";

describe("process utils", () => {
  it("LineSplitter joins chunks and flushes the tail", () => {
    const s = new LineSplitter();
    assert.deepEqual(s.push("a\nb"), ["a"]);
    assert.deepEqual(s.push("c\nd\n"), ["bc", "d"]);
    assert.deepEqual(s.push("tail"), []);
    assert.deepEqual(s.flush(), ["tail"]);
    assert.deepEqual(s.flush(), []);
  });
  it("withoutClaudeParentMarkers removes the markers and keeps the rest", () => {
    const env = { CLAUDECODE: "1", KEEP: "x", [CLAUDE_PARENT_SESSION_ENV_NAMES[0]]: "1" };
    assert.deepEqual(withoutClaudeParentMarkers(env), { KEEP: "x" });
    assert.equal(env.CLAUDECODE, "1");
  });
  it("parsePs parses pid / ppid / pgid / command", () => {
    assert.deepEqual(parsePs("  10  1 10 /bin/claude --x\n"), [{ pid: 10, ppid: 1, pgid: 10, command: "/bin/claude --x" }]);
  });
  it("killGroup (both modes) stops a detached group including grandchildren", async () => {
    for (const mode of ["strict", "lenient"] as const) {
      const child = spawn("sh", ["-c", "sleep 30 & wait"], { detached: true, stdio: "ignore" });
      const exited = new Promise((r) => child.once("exit", r));
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(isGroupAlive(child.pid), true);
      killGroup(child, "SIGKILL", { mode });
      await exited;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(isGroupAlive(child.pid), false);
    }
  });
  it("killGroup strict never signals a group for pid <= 1; lenient does nothing without pid", () => {
    const calls: string[] = [];
    const fake = (pid: number | undefined) => ({ pid, kill: (s: NodeJS.Signals | number | undefined) => { calls.push(String(s)); return true; } });
    killGroup(fake(1), "SIGTERM", { mode: "strict" });
    assert.deepEqual(calls, ["SIGTERM"]);
    killGroup(fake(undefined), "SIGTERM", { mode: "lenient" });
    assert.deepEqual(calls, ["SIGTERM"]);
  });
  it("killGroup lenient does nothing for pid 0 and 1 (never signals own group / all processes)", () => {
    const calls: string[] = [];
    const orig = process.kill;
    process.kill = ((pid: number) => { calls.push(`kill${pid}`); return true; }) as typeof process.kill;
    try {
      const fake = (pid: number) => ({ pid, kill: () => { calls.push("child"); return true; } });
      killGroup(fake(0), "SIGTERM", { mode: "lenient" });
      killGroup(fake(1), "SIGTERM", { mode: "lenient" });
    } finally { process.kill = orig; }
    assert.deepEqual(calls, []);
  });
});
