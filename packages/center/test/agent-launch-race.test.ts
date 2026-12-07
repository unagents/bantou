/**
 * 起動の組み立て（部品の await）の間に stop・2 回目の start・失敗が来ても、起こしてしまう・止まらない・token が残る・
 * 状態が starting のまま残る、が起きない事（remote-control.ts の launch が async になった分の確かめ）。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import type { InteractiveAgentAdapter } from "../src/agents/types.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createSessionTokens, type SessionTokens } from "../src/session-auth.js";
import { createRemoteControlSupervisor, type ChildLike, type SpawnImpl } from "../src/remote-control.js";
import type { StartupOutcome } from "../src/startup-input.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

class Fake extends EventEmitter implements ChildLike {
  pid = 4000;
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      if (String(chunk).includes('"stop"')) setImmediate(() => this.finish());
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  finish(): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code: 0, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
}

let dir: string;
let cfg: Config;
let spawned: number;
let envs: NodeJS.ProcessEnv[];
let tokens: SessionTokens;
let outcomes: StartupOutcome[];
let delayMs: number;
let failBuild: boolean;
const project: ProjectConfig = { name: "pm1", path: "/tmp/pm1", spawn: "same-dir", permissionMode: "plan", autostart: false };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-race-"));
  cfg = parseConfig({ remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200 }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  spawned = 0;
  envs = [];
  outcomes = [];
  delayMs = 60;
  failBuild = false;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function make() {
  tokens = createSessionTokens();
  const real = createClaudeAdapter({ log: () => {}, mcpUrl: () => null });
  const slow: InteractiveAgentAdapter = {
    ...real,
    async buildLaunch(input, exe, env) {
      await sleep(delayMs);
      if (failBuild) throw new Error("組み立ての失敗");
      return real.buildLaunch(input, exe, env);
    },
  };
  const spawnImpl: SpawnImpl = (_c, _a, o) => {
    spawned++;
    envs.push(o.env);
    return new Fake();
  };
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl,
    adapters: { claude: slow },
    wrapper: { core: createCore(), tokens, path: "/fake/wrapper", mcpUrl: () => null },
    onPromptOutcome: (_p, o) => void outcomes.push(o),
  });
  sup.add(project, { wrapper: true });
  return sup;
}

test("組み立ての間の 2 回目の start は起こさず、1 本目の token を消さない", async () => {
  const sup = make();
  const a = sup.start("pm1");
  await sleep(10);
  const b = sup.start("pm1");
  await Promise.all([a, b]);
  assert.equal(spawned, 1);
  assert.equal(sup.status("pm1").state, "starting");
  assert.equal(tokens.verify("pm1", envs[0]!.BANTOU_SESSION_TOKEN ?? ""), true);
  await sup.shutdown();
});

test("組み立ての間に stop: 起こさず、停止のまま、token は残らず、指示は渡らなかったと知らせる", async () => {
  const sup = make();
  const a = sup.start("pm1", { prompt: "最初の指示です、十分に長い文" });
  await sleep(10);
  await sup.stop("pm1");
  await a;
  assert.equal(spawned, 0);
  assert.equal(sup.status("pm1").state, "stopped");
  assert.deepEqual(outcomes, ["failed"]);
  assert.equal(tokens.verify("pm1", "x"), false);
  // 止めた直後の start は通る
  await sup.start("pm1");
  assert.equal(spawned, 1);
  await sup.shutdown();
});

test("組み立ての間に stop → すぐ start: 2 本目だけが起きる", async () => {
  const sup = make();
  const a = sup.start("pm1");
  await sleep(10);
  await sup.stop("pm1");
  const b = sup.start("pm1");
  await Promise.all([a, b]);
  assert.equal(spawned, 1);
  assert.equal(sup.status("pm1").state, "starting");
  assert.equal(tokens.verify("pm1", envs[0]!.BANTOU_SESSION_TOKEN ?? ""), true);
  await sup.shutdown();
});

test("組み立てで投げたら error にして、starting のまま残さない（token も消す）", async () => {
  const sup = make();
  failBuild = true;
  await sup.start("pm1", { prompt: "指示" });
  const s = sup.status("pm1");
  assert.equal(s.state, "error");
  assert.match(s.lastError ?? "", /起動失敗/);
  assert.equal(spawned, 0);
  assert.deepEqual(outcomes, ["failed"]);
  await sup.shutdown();
});

test("組み立ての間に shutdown: 起こさない", async () => {
  const sup = make();
  const a = sup.start("pm1");
  await sleep(10);
  await sup.shutdown();
  await a;
  assert.equal(spawned, 0);
  assert.equal(sup.status("pm1").state, "stopped");
});
