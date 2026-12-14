import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { CLAUDE_PARENT_SESSION_ENV_NAMES } from "../src/agents/claude/parent-env.js";
import { parseConfig, type Config } from "../src/config.js";
import { resolveSessionPath } from "../src/path-env.js";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import { buildRcArgs } from "../src/agents/claude/launch.js";
import { detectConnected, extractUrls } from "../src/agents/claude/screen.js";
import { mergeChildEnv } from "../src/agents/claude/parent-env.js";
import {
  createRemoteControlSupervisor,
  type ChildLike,
  type SpawnImpl,
} from "../src/remote-control.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

class FakeChild extends EventEmitter implements ChildLike {
  pid: number | undefined = 1000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdinData: string[] = [];
  stdin: Writable = new Writable({
    write: (chunk, _enc, cb) => {
      this.stdinData.push(String(chunk));
      cb();
    },
  });
  signals: string[] = [];
  /** SIGTERM で終了するか。 */
  exitOnTerm = true;
  kill(sig: NodeJS.Signals | number = "SIGTERM"): boolean {
    this.signals.push(String(sig));
    if (this.ignoreKill) return true;
    if (sig === "SIGKILL" || this.exitOnTerm) setImmediate(() => this.exitNow(null, sig));
    return true;
  }
  /** kill を全て無視する。 */
  ignoreKill = false;
  /** exit の後に stdout / stderr を閉じて close（実 child と同じ順）。 */
  exitNow(code: number | null, sig: NodeJS.Signals | number | null): void {
    this.emit("exit", code, sig);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", code, sig));
  }
  die(code: number): void {
    this.exitNow(code, null);
  }
}

let dir: string;
let cfg: Config;
let children: { args: string[]; cwd: string; env: NodeJS.ProcessEnv; child: FakeChild }[];
let spawnImpl: SpawnImpl;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-rc-"));
  cfg = parseConfig(
    {
      projects: [{ name: "p1", path: "/tmp/p1" }],
      remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 80 },
      logDir: join(dir, "logs"),
    },
    join(dir, "c.json"),
  );
  children = [];
  spawnImpl = (_cmd, args, o) => {
    const child = new FakeChild();
    children.push({ args, cwd: o.cwd, env: o.env, child });
    return child;
  };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const make = (): ReturnType<typeof createRemoteControlSupervisor> =>
  createRemoteControlSupervisor({ config: cfg, log: () => {}, spawnImpl });

test("buildRcArgs: same-dir / 未指定は --spawn / --capacity を付けず --continue を許す", () => {
  const p = cfg.projects[0];
  assert.equal(p.spawn, "same-dir");
  assert.deepEqual(buildRcArgs(p, cfg.remoteControl, { continue: false }), [
    "remote-control", "--name", "p1-cap", "--permission-mode", "auto",
  ]);
  assert.deepEqual(buildRcArgs(p, cfg.remoteControl, { continue: true }), [
    "remote-control", "--name", "p1-cap", "--permission-mode", "auto", "--continue",
  ]);
  const u = { ...p, spawn: undefined } as unknown as typeof p;
  assert.deepEqual(buildRcArgs(u, cfg.remoteControl, { continue: true }), [
    "remote-control", "--name", "p1-cap", "--permission-mode", "auto", "--continue",
  ]);
});

test("buildRcArgs: worktree / session / capacity 指定は --spawn / --capacity を付け --continue を付けない", () => {
  const p = cfg.projects[0];
  const w = { ...p, spawn: "worktree" as const, permissionMode: "plan" as const };
  assert.deepEqual(buildRcArgs(w, cfg.remoteControl, { continue: true }), [
    "remote-control", "--name", "p1-cap", "--spawn", "worktree", "--permission-mode", "plan",
  ]);
  const s = { ...p, spawn: "session" as const };
  assert.deepEqual(buildRcArgs(s, cfg.remoteControl, { continue: true }), [
    "remote-control", "--name", "p1-cap", "--spawn", "session", "--permission-mode", "auto",
  ]);
  const c = { ...p, capacity: 2 };
  for (const cont of [true, false]) {
    assert.deepEqual(buildRcArgs(c, cfg.remoteControl, { continue: cont }), [
      "remote-control", "--name", "p1-cap", "--spawn", "same-dir", "--permission-mode", "auto", "--capacity", "2",
    ]);
  }
});

test("extractUrls / detectConnected", () => {
  assert.deepEqual(extractUrls("Open https://claude.ai/code/session_01AbC-d_e now"), {
    sessionUrl: "https://claude.ai/code/session_01AbC-d_e",
  });
  assert.deepEqual(extractUrls("env: https://claude.ai/code?environment=env_01xyz"), {
    environmentUrl: "https://claude.ai/code?environment=env_01xyz",
  });
  assert.deepEqual(extractUrls("nothing here https://example.com/"), {});
  assert.equal(detectConnected("Remote Control: Connected"), true);
  assert.equal(detectConnected("Disconnected"), false);
  assert.equal(detectConnected("connecting..."), false);
});

test("未定義 project は例外", async () => {
  const sup = make();
  await assert.rejects(sup.start("nope"), /未定義の project/);
  assert.throws(() => sup.status("nope"), /未定義の project/);
});

test("shutdown は全 project を停止", async () => {
  cfg = parseConfig(
    {
      projects: [{ name: "a", path: "/tmp/a" }, { name: "b", path: "/tmp/b" }],
      remoteControl: { stopGraceMs: 80 },
      logDir: join(dir, "logs"),
    },
    join(dir, "c.json"),
  );
  const sup = make();
  await sup.start("a");
  await sup.start("b");
  await sup.shutdown();
  assert.deepEqual(sup.list().map((s) => s.state), ["stopped", "stopped"]);
});

// 0.1.81 は古い世代（起こし直しの前の claude）の画面の出力も新しい起動の状態へ混ぜた（接続・URL）。今は無視する。
// 0.1.81 の動きに頼る所は無い（出力の届く先: status の接続・URL・認証、入力の停止の解除、確認への自動の返事、最後の行。どれも新しい起動の物だけでよい）。
test("start の mkdir 待ち中に stop されたら起動しない", async () => {
  const sup = make();
  const p = sup.start("p1");
  const q = sup.stop("p1");
  const st = await p;
  await q;
  assert.equal(children.length, 0);
  assert.equal(st.state, "stopped");
});

test("shutdown 後の start は起動しない", async () => {
  const sup = make();
  await sup.shutdown();
  const st = await sup.start("p1");
  assert.equal(children.length, 0);
  assert.equal(st.state, "stopped");
});

test("mergeChildEnv: base < remoteControl.env < project.env、API キーと TMUX は常に除く", () => {
  const env = mergeChildEnv(
    { A: "base", B: "base", C: "base", ANTHROPIC_API_KEY: "k", TMUX: "t" },
    { B: "rc", C: "rc", D: "rc", ANTHROPIC_API_KEY: "inj", TMUX: "inj" },
    { C: "proj", E: "proj" },
  );
  assert.deepEqual(env, { A: "base", B: "rc", C: "proj", D: "rc", E: "proj" });
});

test("mergeChildEnv: center の env から引き継いだ Claude Code の親の session の印は外し、設定で書いた値は残す", () => {
  const base: NodeJS.ProcessEnv = { A: "base", CLAUDE_CONFIG_DIR: "/cfg", CLAUDE_CODE_USE_BEDROCK: "1" };
  for (const n of CLAUDE_PARENT_SESSION_ENV_NAMES) base[n] = "parent";
  const env = mergeChildEnv(base, { BANTOU_X: "rc" }, { CLAUDE_EFFORT: "high" });
  for (const n of CLAUDE_PARENT_SESSION_ENV_NAMES) if (n !== "CLAUDE_EFFORT") assert.equal(env[n], undefined, n);
  assert.equal(env.CLAUDE_EFFORT, "high");
  assert.equal(env.A, "base");
  assert.equal(env.CLAUDE_CONFIG_DIR, "/cfg");
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, "1");
  assert.equal(env.BANTOU_X, "rc");
  // 元の env は変えない
  assert.equal(base.CLAUDE_CODE_CHILD_SESSION, "parent");
  for (const n of ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT"]) assert.ok(CLAUDE_PARENT_SESSION_ENV_NAMES.includes(n), n);
});

const MIN_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

async function withProcessPath(fn: () => Promise<void>): Promise<void> {
  const saved = process.env.PATH;
  try {
    await fn();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
}

test("rc 直起動（buildRcArgs）は --settings / --mcp-config を渡さない = bantou の MCP が無いので permissions.allow も付けない", () => {
  const args = buildRcArgs(cfg.projects[0], cfg.remoteControl, { continue: false });
  assert.ok(!args.includes("--settings"));
  assert.ok(!args.includes("--mcp-config"));
});

// ---- 準備完了（connected）と遠隔の URL を分ける: 遠隔の URL を出さない偽のエージェント ----

test("markReady は起動していない session・終了後の古い起動には何もしない", async () => {
  const sup = make();
  sup.markReady("p1", "event");
  assert.equal(sup.status("p1").state, "stopped");
  assert.equal(sup.status("p1").ready, undefined);
  await sup.shutdown();
});

/** 遠隔の URL を持たない部品（準備完了を event でしか知れない）。claude は stall の印を持たない（0.1.81 と同じ）。 */
const noUrlAdapters = (): { claude: ReturnType<typeof createClaudeAdapter> } => {
  const real = createClaudeAdapter({ log: () => {}, mcpUrl: () => null });
  return { claude: { ...real, capabilities: { ...real.capabilities, remoteUrl: false } } };
};

