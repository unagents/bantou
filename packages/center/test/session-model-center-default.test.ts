// #11 AP13-17(2): center 共通の remoteControl.model が在る時、model の無い claude の記録は今まで起動していた値で固定する（D112）。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { modelFor, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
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


const RCS: Array<[string, string | undefined]> = [["共通の設定なし", undefined], ["定義の既定と同じ(sonnet)", "sonnet"], ["一覧に在る別の値(haiku)", "haiku"], ["一覧に無い値", "claude-x-20990101"]];
for (const [label, rc] of RCS) for (const withAgent of [false, true]) {
  test(`共通の設定 ${label} × agentId ${withAgent ? "在り" : "無し"}: 公開版の起動の値と 1 回目・2 回目が一致する`, async () => {
    const cfg = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [], ...(rc ? { remoteControl: { model: rc } } : {}) }, join(dir, "c.json"));
    const row = { name: "a", path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", ...(withAgent ? { agentId: "a-1" } : {}) } as SavedSession;
    const boot = async () => {
      const fs = fakeSupervisor();
      const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
      const mgr = createSessionManager({ config: cfg, supervisor: fs.sup, store, log: () => {}, waitMs: 0, namedAgentInfo: (id: string) => (id === "a-1" ? { kind: "claude", name: "a-1", defaultModelId: "sonnet" } : null), conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
      mgrs.push(mgr);
      await mgr.restore();
      await mgr.start("a").catch(() => undefined);
      return { ...fs, mgr };
    };
    await writeFile(join(dir, "sessions.json"), JSON.stringify([row]));
    const publicArg = modelFor(CLAUDE_CAPABILITIES, undefined, rc);
    const first = await boot();
    const arg1 = modelFor(CLAUDE_CAPABILITIES, first.agentConfig.get("a"), cfg.remoteControl.model);
    // 公開版は共通の設定が在ればその値。無ければ（この版は）定義の既定、定義が無ければ部品の既定（undefined）
    const expected = publicArg ?? (withAgent ? "sonnet" : undefined);
    assert.equal(arg1, expected, "1 回目");
    for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
    // 共通の設定を後から替えても、固定した後の session には波及しない
    cfg.remoteControl.model = "opus";
    const second = await boot();
    assert.equal(modelFor(CLAUDE_CAPABILITIES, second.agentConfig.get("a"), cfg.remoteControl.model), withAgent || rc ? expected : "opus", "2 回目");
  });
}
