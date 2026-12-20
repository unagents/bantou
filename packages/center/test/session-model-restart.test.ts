// W38: setSessionModel の restart の安全確認（resession と同じ check）。断る時も保存は済み、答えに理由が入る。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { modelFor, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/registry.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const agentConfig = new Map<string, Record<string, unknown> | undefined>();
  const sup = {
    add: (p: ProjectConfig, o?: { agentConfig?: Record<string, unknown> }) => {
      calls.push(`add:${p.name}`);
      agentConfig.set(p.name, o?.agentConfig);
      map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus);
    },
    remove: async (n: string) => {
      calls.push(`remove:${n}`);
      map.delete(n);
    },
    start: async (n: string) => {
      calls.push(`start:${n}`);
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    stop: async (n: string) => {
      calls.push(`stop:${n}`);
      const s = map.get(n)!;
      s.state = "stopped";
      return { ...s };
    },
    setAgentConfig: (n: string, c: Record<string, unknown> | undefined) => {
      calls.push(`setAgentConfig:${n}`);
      agentConfig.set(n, c);
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, agentConfig };
}

let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-model-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

type Flags = { inputLocked?: boolean; needsInput?: boolean; stalled?: boolean; running?: number; waitingReply?: number; wakeStartup?: boolean; resessionPending?: boolean; startupPending?: boolean; working?: boolean };
const setup = (flags: Flags = {}) => {
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({
    config,
    supervisor: fs.sup,
    store,
    centerStore,
    log: () => {},
    waitMs: 0,
    inputLocked: () => flags.inputLocked === true,
    remote: () => ({ running: flags.running ?? 0, waitingReply: flags.waitingReply ?? 0 }),
    activity: () => ({ activity: flags.needsInput === true ? "needs-input" : flags.working === true ? "working" : "idle", activityAt: null, background: { subagents: 0, tasks: 0 }, backgroundKnown: true }),
    // 引継ぎつきの wake の指示（settle を呼ばない = 引継ぎが渡ったか未確認のまま = waking が残る）
    ...(flags.wakeStartup === true ? { wakeStartup: async () => ({ prompt: "WAKE", settle: async () => {} }) } : {}),
    resessionPending: () => flags.resessionPending === true,
    startupPending: () => flags.startupPending === true,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] },
  } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, flags };
};

const cases: [string, Flags, RegExp][] = [
  ["inputLocked", { inputLocked: true }, /起動の途中/],
  ["needs-input", { needsInput: true }, /needs-input/],
  ["remote.running", { running: 1 }, /未完了の remote の指示/],
  ["remote.waitingReply", { waitingReply: 2 }, /未返答の ask/],
  // R20 M-a: 眠らせる・リセッションの途中（引継ぎを頼んだ後）、起動の確認の画面、作業中（interrupt 無し）
  ["スリープ・リセッションの途中", { resessionPending: true }, /^スリープ・リセッションの途中/],
  ["起動の確認の画面", { startupPending: true }, /^起動の確認の画面で止まっている/],
  ["作業中（interrupt 無し）", { working: true }, /^作業中。中断して反映するには確認が要る$/],
];
for (const [label, flags, reason] of cases) {
  test(`setModel(restart): ${label} の session は起こし直さず、保存して理由を返す`, { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
    const { mgr, calls, agentConfig } = setup();
    await mgr.create({ name: "a" });
    const s2 = setup(flags);
    await s2.mgr.restore();
    calls.length = 0;
    const r = await s2.mgr.setModel("a", "claude-y", { restart: true });
    assert.equal(r.model, "claude-y");
    assert.equal(r.modelRestarted, false);
    assert.match(r.modelRestartReason ?? "", reason);
    assert.deepEqual(s2.agentConfig.get("a"), { model: "claude-y" });
    assert.ok(!s2.calls.includes("stop:a"), s2.calls.join(","));
    const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
    assert.deepEqual(saved.find((x) => x.name === "a")?.agentConfig, { model: "claude-y" });
  });
}

test("setModel(restart): 安全な状態の session は起こし直す（stop → start）", { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "a" });
  calls.length = 0;
  const r = await mgr.setModel("a", "claude-y", { restart: true });
  assert.equal(r.modelRestarted, true);
  assert.equal(r.modelRestartReason, null);
  assert.deepEqual(calls.filter((c) => c.startsWith("stop") || c.startsWith("start")), ["stop:a", "start:a"]);
});

test("setModel(restart): 起こしている途中（waking。引継ぎが渡ったか未確認）の session は起こし直さず、保存して理由を返す", async () => {
  const { mgr, calls, agentConfig } = setup({ wakeStartup: true });
  await mgr.create({ name: "a" });
  await mgr.sleep("a", { handoff: { id: "c1:handoff-1", stored: "memory" } });
  await mgr.wake("a");
  const saved0 = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.equal(saved0.find((x) => x.name === "a")?.waking, true, "前提: waking が保存されている");
  calls.length = 0;
  const r = await mgr.setModel("a", "claude-y", { restart: true });
  assert.equal(r.model, "claude-y");
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /起こしている途中/);
  assert.deepEqual(agentConfig.get("a"), { model: "claude-y" });
  assert.ok(!calls.includes("stop:a"), calls.join(","));
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((x) => x.name === "a")?.agentConfig, { model: "claude-y" });
});

test("setModel(restart): 起動の途中で止まった session（startupStalled）は起こし直さない", async () => {
  const { mgr, calls, sup } = setup();
  await mgr.create({ name: "a" });
  const st = (sup.list() as unknown as { project: string }[]).find((p) => p.project === "a");
  assert.ok(st);
  // fake の status に起動の止まりの印を載せる
  const orig = sup.list.bind(sup);
  (sup as unknown as { list: () => unknown[] }).list = () => orig().map((p) => (p.project === "a" ? { ...p, startupStall: { at: new Date().toISOString() } } : p));
  calls.length = 0;
  const r = await mgr.setModel("a", "claude-y", { restart: true });
  assert.equal(r.modelRestarted, false);
  assert.ok((r.modelRestartReason ?? "").length > 0);
  assert.ok(!calls.includes("stop:a"));
});

test("setModel(restart): 止まっている・眠っている session は起こさず理由を返す。restart 無しは null", async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "a" });
  await mgr.sleep("a");
  calls.length = 0;
  const r = await mgr.setModel("a", "claude-y", { restart: true });
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /眠っている/);
  assert.ok(!calls.some((c) => c.startsWith("start")));
  const r2 = await mgr.setModel("a", "claude-z");
  assert.equal(r2.modelRestarted, null);
  assert.equal(r2.modelRestartReason, null);
});

test("setModel(restart): 起こし直しに失敗したら、保存は済みで理由を返す（error にしない）", { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
  const { mgr, sup } = setup();
  await mgr.create({ name: "a" });
  (sup as unknown as { start: () => Promise<never> }).start = async () => {
    throw new Error("boom");
  };
  const r = await mgr.setModel("a", "claude-y", { restart: true });
  assert.equal(r.model, "claude-y");
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /保存は済み、起こし直しに失敗: boom/);
});

test("setModel: 200 文字を超える名前は断る（L2）", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "a" });
  await assert.rejects(mgr.setModel("a", "m".repeat(201)), /長すぎる/);
  const r = await mgr.setModel("a", "m".repeat(200));
  assert.equal(r.model, "m".repeat(200));
});

test("effectiveModel: supervisor の答え（modelFor）を返す。口が無ければ session の model", async () => {
  const { mgr, sup } = setup();
  await mgr.create({ name: "a" });
  assert.equal(mgr.list().find((s) => s.name === "a")?.effectiveModel, null);
  (sup as unknown as { effectiveModel: (n: string) => string | null }).effectiveModel = (n) => (n === "a" ? modelFor(CLAUDE_CAPABILITIES, undefined, "center-x") ?? null : null);
  assert.equal(mgr.list().find((s) => s.name === "a")?.effectiveModel, "center-x");
});

test("setModel(restart): 作業中の session は interrupt: false でも起こし直さない（R20 M-a）", { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
  const { mgr } = setup();
  await mgr.create({ name: "a" });
  const s2 = setup({ working: true });
  await s2.mgr.restore();
  s2.calls.length = 0;
  const r = await s2.mgr.setModel("a", "claude-y", { restart: true, interrupt: false });
  assert.equal(r.modelRestarted, false);
  assert.match(r.modelRestartReason ?? "", /作業中/);
  assert.ok(!s2.calls.includes("stop:a"), s2.calls.join(","));
});

test("setModel(restart): 作業中の session は interrupt: true の時だけ起こし直す（R20 M-a）", { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
  const { mgr } = setup();
  await mgr.create({ name: "a" });
  const s2 = setup({ working: true });
  await s2.mgr.restore();
  s2.calls.length = 0;
  const r = await s2.mgr.setModel("a", "claude-y", { restart: true, interrupt: true });
  assert.equal(r.modelRestarted, true);
  assert.deepEqual(s2.calls.filter((c) => c.startsWith("stop") || c.startsWith("start")), ["stop:a", "start:a"]);
});

test("setModel(restart): 断る文は model 向け（リセッション・申告の文を出さない。R20 L-a）", { skip: "E2-3 で消す（端末の道: 端末の supervisor の stop/start と、端末の旗 inputLocked・remote・activity で起こし直しを決める。会話の道は restart が常に通る）" }, async () => {
  for (const flags of [{ inputLocked: true }, { needsInput: true }, { running: 1 }, { waitingReply: 1 }] as Flags[]) {
    const { mgr } = setup();
    await mgr.create({ name: "a" });
    const s2 = setup(flags);
    await s2.mgr.restore();
    const r = await s2.mgr.setModel("a", "claude-y", { restart: true });
    const reason = r.modelRestartReason ?? "";
    assert.match(reason, /の間は起こし直さない。次の起動から反映する$/, reason);
    assert.doesNotMatch(reason, /リセッション|申告/, reason);
  }
});
