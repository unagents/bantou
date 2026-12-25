/**
 * E2-2h: setModel(restart) の「起こし直してよいか」の判定を会話の道（本物の会話の supervisor + 偽の stream の claude）で確かめる。
 * 端末の道の test/session-model-restart.test.ts（skip）と同じ意味。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-e2h-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};

type Flags = { running?: number; waitingReply?: number; resessionPending?: boolean; startupPending?: boolean };
let n = 0;
/** conversationLaunch（起動の値の解決。Issue #126）を呼んだ session の名前。 */
const launches: string[] = [];
async function setup(flags: Flags = {}): Promise<SessionManager> {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const log = () => {};
  let mgr!: SessionManager;
  const sup = createRemoteControlSupervisor({
    config, log,
    spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
    memoryOf: (name) => mgr.memoryOf(name),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const resolveLaunch = sup.conversationLaunch!.bind(sup);
  sup.conversationLaunch = async (name, tempKey) => {
    launches.push(name);
    return resolveLaunch(name, tempKey);
  };
  mgr = createSessionManager({
    config, supervisor: sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log, waitMs: 0,
    remote: () => ({ running: flags.running ?? 0, waitingReply: flags.waitingReply ?? 0 }),
    resessionPending: () => flags.resessionPending === true,
    startupPending: () => flags.startupPending === true,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_SLOW_MARK: "SLOW", FAKE_SLOW_MS: "4000" } },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); });
  await mgr.create({ name: "a" });
  await until(() => mgr.list()[0]!.state === "connected");
  return mgr;
}
const pidOf = (m: SessionManager) => m.list()[0]!.pid;

const cases: [string, Flags, RegExp][] = [
  ["remote.running", { running: 1 }, /未完了の remote の指示/],
  ["remote.waitingReply", { waitingReply: 2 }, /未返答の ask/],
  ["スリープ・リセッションの途中", { resessionPending: true }, /^スリープ・リセッションの途中/],
  ["起動の確認の画面", { startupPending: true }, /^起動の確認の画面で止まっている/],
];
for (const [label, flags, reason] of cases) {
  test(`E2h-model ${label} の会話の session は起こし直さず、保存して理由を返す`, async () => {
    const mgr = await setup(flags);
    const pid = pidOf(mgr);
    const r = await mgr.setModel("a", "opus", { restart: true });
    assert.equal(r.model, "opus");
    assert.equal(r.modelRestarted, false);
    assert.match(r.modelRestartReason ?? "", reason);
    assert.equal(pidOf(mgr), pid, "起こし直していない");
  });
}

test("E2h-model 安全な状態の会話の session は起こし直す（pid が替わる）", async () => {
  const mgr = await setup();
  const pid = pidOf(mgr);
  const r = await mgr.setModel("a", "opus", { restart: true });
  assert.equal(r.modelRestarted, true);
  assert.equal(r.modelRestartReason, null);
  await until(() => mgr.list()[0]!.state === "connected" && pidOf(mgr) !== pid);
});

test("E2h-model 眠っている会話の session は起こさず理由を返す。restart 無しは null", async () => {
  const mgr = await setup();
  await mgr.sleep("a");
  const r = await mgr.setModel("a", "opus", { restart: true });
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /眠っている/);
  const r2 = await mgr.setModel("a", "haiku");
  assert.equal(r2.modelRestarted, null);
  assert.equal(r2.modelRestartReason, null);
});

test("E2h-model 作業中（busy）の会話の session は interrupt 無しでは起こし直さない。interrupt: true の時だけ起こし直す", async () => {
  const mgr = await setup();
  const pid = pidOf(mgr);
  assert.equal(await mgr.conversationSend?.("a", "SLOW work"), true);
  await until(() => mgr.list()[0]!.activity === "working");
  const r = await mgr.setModel("a", "opus", { restart: true, interrupt: false });
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /^作業中。中断して反映するには確認が要る$/);
  assert.equal(pidOf(mgr), pid);
  const r2 = await mgr.setModel("a", "haiku", { restart: true, interrupt: true });
  assert.equal(r2.modelRestarted, true);
  await until(() => mgr.list()[0]!.state === "connected" && pidOf(mgr) !== pid);
});

test("E2h-model 未返答の ask がある会話の session は needs-input で、model 向けの文で断る", async () => {
  const mgr = await setup();
  const pid = pidOf(mgr);
  assert.equal(await mgr.conversationSend?.("a", "ask"), true);
  await until(() => (mgr.conversationOf?.("a")?.askBroker?.pending().length ?? 0) > 0);
  assert.equal(mgr.list()[0]!.activity, "needs-input");
  const r = await mgr.setModel("a", "opus", { restart: true, interrupt: true });
  assert.equal(r.modelRestarted, false);
  const reason = r.modelRestartReason ?? "";
  assert.match(reason, /needs-input.*の間は起こし直さない。次の起動から反映する$/);
  assert.doesNotMatch(reason, /リセッション|申告/);
  assert.equal(pidOf(mgr), pid);
});

test("#126 setModel(restart) の起こし直しは、起動の値を 1 回だけ解決する", async () => {
  const mgr = await setup();
  const pid = pidOf(mgr);
  const before = launches.length;
  const r = await mgr.setModel("a", "opus", { restart: true });
  assert.equal(r.modelRestarted, true);
  await until(() => mgr.list()[0]!.state === "connected" && pidOf(mgr) !== pid);
  assert.equal(launches.length - before, 1, "起こし直し 1 回につき conversationLaunch は 1 回");
});
