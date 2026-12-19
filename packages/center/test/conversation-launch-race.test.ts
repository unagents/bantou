/**
 * 起動の組み立て（adapter.buildLaunch の await）の間に stop・失敗が来ても、起こしてしまう・状態が starting のまま残る、が起きない事
 * （端末の道の agent-launch-race.test.ts の、会話の道での同じ性質。偽の stream の claude = fixtures/fake-claude-supervisor.mjs。起こしたかは argv の書き出しで見る）。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { createClaudeAdapter } from "../src/agents/claude/adapter.js";
import type { InteractiveAgentAdapter } from "../src/agents/types.js";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-lrace-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let n = 0;
let failBuild = false;
/** 組み立て（buildLaunch）に入った回数。rig ごとに 0 に戻す。 */
let buildEntered = 0;
function rig() {
  const dir = join(ROOT, `r${++n}`);
  const out = join(dir, "argv.json");
  failBuild = false;
  buildEntered = 0;
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const log = () => {};
  const real = createClaudeAdapter({ log: () => {}, mcpUrl: () => null });
  const slow: InteractiveAgentAdapter = {
    ...real,
    async buildLaunch(input, exe, env) {
      buildEntered++;
      await sleep(80);
      if (failBuild) throw new Error("組み立ての失敗");
      return real.buildLaunch(input, exe, env);
    },
  };
  const sup = createRemoteControlSupervisor({
    config,
    log,
    spawnImpl: () => {
      throw new Error("端末の道の起動はしない");
    },
    adapters: { claude: slow },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
  });
  const mgr = createSessionManager({
    config,
    supervisor: sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<Record<string, unknown>>(join(dir, "center-settings.json"), log),
    log,
    waitMs: 0,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: out } },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
    await sup.shutdown();
  });
  return { mgr, sup, out };
}

test("組み立ての間に stop: 停止のまま残る（starting・connected に戻らない）", async () => {
  const r = rig();
  await r.mgr.restore();
  const a = r.mgr.create({ name: "pm1" });
  // 組み立て（80ms かかる）に入るまで待ってから止める。時間（20ms）で待つと、重い時は supervisor への登録の前で、stop が「未定義の project」で落ちる
  for (let i = 0; i < 400 && !(buildEntered > 0 && r.sup.list().some((s) => s.project === "pm1")); i++) await sleep(5);
  await r.mgr.stop("pm1");
  await a.catch(() => {});
  await sleep(200);
  // create と stop は直列なので、起きてから止まる事もある。残らない事（停止のまま、起こし直されない）を見る
  assert.equal(r.mgr.list().find((s) => s.name === "pm1")?.state, "stopped");
});

test("組み立てで投げたら error にして、starting のまま残さない（理由に起動失敗）", async () => {
  const r = rig();
  failBuild = true;
  await r.mgr.restore();
  await r.mgr.create({ name: "pm1" });
  await sleep(200);
  const s = r.mgr.list().find((x) => x.name === "pm1")!;
  assert.equal(s.state, "error");
  assert.match(s.lastError ?? "", /起動失敗/);
  assert.equal(existsSync(r.out), false);
});
