// エージェントごとの設定（model 以外）の保存（setAgentOption）。鍵と値の検査・保存・次の起動への反映・起こし直さない事・model と互いに消さない事。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { descriptorOf } from "../src/agents/registry.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { AGENT_OPTION_MAX_LENGTH, type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";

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
const jai = descriptorOf("jai")!;
const realProbe = jai.probe;
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても結果が変わらない様、無い物として固定する
beforeEach(() => { setJaiModelsReaderForTest(() => null); });
afterEach(() => { setJaiModelsReaderForTest(null); });
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-agent-option-"));
  // JAI の SDK（非公開）は無い host が在る。ここで見るのは設定の保存なので、JAI は使える物とする。
  jai.probe = async () => ({ ok: true, path: "/fake/jai-addon.node", source: "config" });
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  jai.probe = realProbe;
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const setup = () => {
  const fs = fakeSupervisor();
  const logs: string[] = [];
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}), centerStore, log: (m: string) => void logs.push(m), waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, logs };
};

test("setAgentOption: その部品に無い鍵・model・未定義の session は断り、何も保存しない", async () => {
  const { mgr, agentConfig, calls } = setup();
  await mgr.create({ name: "a", start: false });
  calls.length = 0;
  await assert.rejects(mgr.setAgentOption("a", "project", "p1"), /このエージェントに無い設定/);
  await assert.rejects(mgr.setAgentOption("a", "model", "x"), /setSessionModel/);
  await assert.rejects(mgr.setAgentOption("zz", "project", "p1"), /未定義/);
  assert.equal(agentConfig.get("a"), undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(mgr.list().find((s) => s.name === "a")?.agentOptions, []);
});

test("jai は model だけ: agent・project の鍵は断り、何も保存しない。model は setModel で保存され、agentOptions には出ない", async () => {
  const { mgr, agentConfig, calls } = setup();
  await mgr.create({ name: "j", agent: "jai", start: false } as never);
  calls.length = 0;
  await assert.rejects(mgr.setAgentOption("j", "project", "p1"), /このエージェントに無い設定/);
  await assert.rejects(mgr.setAgentOption("j", "agent", "ag-1"), /このエージェントに無い設定/);
  await assert.rejects(mgr.setAgentOption("j", "project", "x".repeat(AGENT_OPTION_MAX_LENGTH + 1)), /このエージェントに無い設定/);
  assert.equal(agentConfig.get("j"), undefined);
  assert.deepEqual(calls, []);
  await mgr.setModel("j", "jai-a");
  assert.deepEqual(agentConfig.get("j"), { model: "jai-a" });
  const row = mgr.list().find((s) => s.name === "j");
  assert.deepEqual(row?.agentOptions, []);
  assert.equal(row?.model, "jai-a");
  // 既定でない agent の記録は agent-sessions.json に書かれる（両方を読む）
  const readList = async (f: string): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, f), "utf8").catch(() => "[]")) as SavedSession[];
  const saved = [...(await readList("sessions.json")), ...(await readList("agent-sessions.json"))];
  assert.deepEqual(saved.find((s) => s.name === "j")?.agentConfig, { model: "jai-a" });
  await mgr.setModel("j", null);
  assert.equal(agentConfig.get("j"), undefined);
});

test("jai の model: center を起こし直しても残り、起動の設定（agentConfig）に載る", async () => {
  const first = setup();
  await first.mgr.create({ name: "j", agent: "jai", start: false } as never);
  await first.mgr.setModel("j", "jai-a");
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.agentConfig.get("j"), { model: "jai-a" });
  const row = second.mgr.list().find((s) => s.name === "j");
  assert.deepEqual(row?.agentOptions, []);
  assert.equal(row?.model, "jai-a");
});
