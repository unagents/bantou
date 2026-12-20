// W32: session ごとの model の入れ替え（setModel）。保存・次の起動への反映・他の session に効かない事・眠っている session を起こさない事。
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

const setup = () => {
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, centerStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr };
};

test("setModel: 保存され、次の起動の --model に効く。他の session は変わらない。null で既定に戻る", async () => {
  const { mgr, agentConfig } = setup();
  await mgr.create({ name: "a" });
  await mgr.create({ name: "b" });
  const r = await mgr.setModel("a", "claude-y");
  assert.equal(r.model, "claude-y");
  assert.deepEqual(agentConfig.get("a"), { model: "claude-y" });
  assert.equal(agentConfig.get("b"), undefined);
  assert.equal(modelFor(CLAUDE_CAPABILITIES, agentConfig.get("a"), "center-x"), "claude-y");
  assert.equal(modelFor(CLAUDE_CAPABILITIES, agentConfig.get("b"), "center-x"), "center-x");
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((s) => s.name === "a")?.agentConfig, { model: "claude-y" });
  assert.equal(saved.find((s) => s.name === "b")?.agentConfig, undefined);
  assert.equal(mgr.list().find((s) => s.name === "b")?.model, null);
  const back = await mgr.setModel("a", null);
  assert.equal(back.model, null);
  assert.equal(agentConfig.get("a"), undefined);
  await assert.rejects(mgr.setModel("a", "-bad model"), /model は/);
  await assert.rejects(mgr.setModel("zz", "x"), /未定義/);
});

test("setModel: center を起こし直しても残り、起動の設定（agentConfig）に載る", async () => {
  const first = setup();
  await first.mgr.create({ name: "a" });
  await first.mgr.setModel("a", "claude-z");
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.agentConfig.get("a"), { model: "claude-z" });
  assert.equal(second.mgr.list().find((s) => s.name === "a")?.model, "claude-z");
});

test("setModel: 止まっている session は起こさない（保存だけ）", async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "a", start: false });
  calls.length = 0;
  const r = await mgr.setModel("a", "claude-y");
  assert.equal(r.model, "claude-y");
  assert.deepEqual(calls, ["setAgentConfig:a"], "start も stop も呼ばない");
});
