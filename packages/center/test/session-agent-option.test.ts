// エージェントごとの設定（model 以外）の保存（setAgentOption）。鍵と値の検査・保存・次の起動への反映・起こし直さない事・model と互いに消さない事。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { AGENT_OPTION_MAX_LENGTH, createSessionManager, type SavedSession } from "../src/sessions.js";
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
const oldPath = process.env.PATH;
const oldJaiHost = process.env.JAI_HOST_PATH;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-agent-option-"));
  // この機械の jai-host に頼らない: create は jai の確かめ（probeAgents）をやり直すので、hello を答えるだけの偽の jai-host を PATH の先頭に足す（JAI_HOST_PATH は外す）
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "jai-host"), '#!/bin/sh\nread l; echo \'{"id":"s-probe","kind":"response","payload":{"ok":true,"result":{"capabilities":[],"hostVersion":"9.9.9","protocolVersion":1}},"protocolVersion":1}\'\n', { mode: 0o755 });
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  delete process.env.JAI_HOST_PATH;
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  process.env.PATH = oldPath;
  if (oldJaiHost === undefined) delete process.env.JAI_HOST_PATH;
  else process.env.JAI_HOST_PATH = oldJaiHost;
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

test("setAgentOption（jai の project）: 前後の空白を落として保存し、起動の設定に載る。model と互いに消さない。null・空で既定に戻る。起こし直さない", async () => {
  const { mgr, agentConfig, calls, logs } = setup();
  await mgr.create({ name: "j", agent: "jai", start: false } as never);
  calls.length = 0;
  const r = await mgr.setAgentOption("j", "project", "  p1  ");
  assert.deepEqual(r.agentOptions, [{ key: "project", value: "p1" }]);
  assert.deepEqual(agentConfig.get("j"), { project: "p1" });
  assert.deepEqual(calls, ["setAgentConfig:j"], "start も stop も呼ばない");
  // 値は log に出さない
  assert.ok(logs.some((l) => l.includes("j project")) && !logs.some((l) => l.includes("p1")));
  // model を足しても project は残り、agentOptions に model は出ない
  await mgr.setModel("j", "jai-a");
  assert.deepEqual(agentConfig.get("j"), { project: "p1", model: "jai-a" });
  const row = mgr.list().find((s) => s.name === "j");
  assert.deepEqual(row?.agentOptions, [{ key: "project", value: "p1" }]);
  assert.equal(row?.model, "jai-a");
  // 既定でない agent の記録は agent-sessions.json に書かれる（両方を読む）
  const readList = async (f: string): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, f), "utf8").catch(() => "[]")) as SavedSession[];
  const saved = [...(await readList("sessions.json")), ...(await readList("agent-sessions.json"))];
  assert.deepEqual(saved.find((s) => s.name === "j")?.agentConfig, { project: "p1", model: "jai-a" });
  // 断る値。保存は変わらない
  await assert.rejects(mgr.setAgentOption("j", "project", "x".repeat(AGENT_OPTION_MAX_LENGTH + 1)), /長すぎる/);
  await assert.rejects(mgr.setAgentOption("j", "project", "a\nb"), /制御文字/);
  assert.deepEqual(agentConfig.get("j"), { project: "p1", model: "jai-a" });
  // 既定に戻す（null・空白だけ）。model は残る
  const back = await mgr.setAgentOption("j", "project", null);
  assert.deepEqual(back.agentOptions, []);
  assert.deepEqual(agentConfig.get("j"), { model: "jai-a" });
  await mgr.setAgentOption("j", "project", "p2");
  assert.deepEqual((await mgr.setAgentOption("j", "project", "   ")).agentOptions, []);
  await mgr.setModel("j", null);
  assert.equal(agentConfig.get("j"), undefined);
});

test("setAgentOption: center を起こし直しても残り、起動の設定（agentConfig）に載る", async () => {
  const first = setup();
  await first.mgr.create({ name: "j", agent: "jai", start: false } as never);
  await first.mgr.setAgentOption("j", "project", "p1");
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.agentConfig.get("j"), { project: "p1" });
  assert.deepEqual(second.mgr.list().find((s) => s.name === "j")?.agentOptions, [{ key: "project", value: "p1" }]);
});
