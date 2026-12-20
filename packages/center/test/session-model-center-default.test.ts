// #11 AP13-18(1): 公開版の形の state を、この版の起動と同じ順（daemon.ts:239 migrateAgentsV2 → :241 fillDefaultModels → :248 createNamedAgentStore → :343 createSessionManager → restore → start）で通す。
// daemon.ts は組み立てを 1 つの関数にまとめていて部分だけ呼べないので、順を書き写す（根拠は上の行番号）。
// #11 AP13-17(2): center 共通の remoteControl.model が在る時、model の無い claude の記録は今まで起動していた値で固定する（D112）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { modelFor, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import { migrateAgentsV2, fillDefaultModels } from "../src/agents-migrate.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { catalogFor, selectionSourceOf } from "../src/agent-catalogs.js";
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

const V2_ROW = { id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null };
type Boot = { agentConfig: Map<string, Record<string, unknown> | undefined>; mgr: ReturnType<typeof createSessionManager>; cfg: Config };
async function bootLikeDaemon(stateDir: string, rc: string | undefined): Promise<Boot> {
  const cfg = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [], ...(rc ? { remoteControl: { model: rc } } : {}) }, join(dir, "c.json"));
  migrateAgentsV2({ dir: stateDir, codexExecutableOk: () => false });
  fillDefaultModels({ dir: stateDir, catalogOf: catalogFor, currentModel: cfg.remoteControl.model ?? null });
  const named = createNamedAgentStore({ dir: stateDir, catalogOf: selectionSourceOf });
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(stateDir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config: cfg, supervisor: fs.sup, store, log: () => {}, waitMs: 0, namedLaunch: (id: string) => named.launchFor(id) ?? undefined, namedAgentInfo: (id: string) => named.getSync(id), pickAgent: (rec: never) => named.pickFor(rec), conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as unknown as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  await mgr.restore();
  await mgr.start("a").catch(() => undefined);
  return { agentConfig: fs.agentConfig, mgr, cfg };
}
const view = (b: Boot) => { const s = b.mgr.list().find((x) => x.name === "a") as unknown as { modelId: string | null; modelListed: boolean | null; modelSource: string | null }; return { arg: modelFor(CLAUDE_CAPABILITIES, b.agentConfig.get("a"), b.cfg.remoteControl.model), modelId: s.modelId, modelListed: s.modelListed, modelSource: s.modelSource }; };
const stopAll = async () => { for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {}); };

const RCS: Array<[string, string | undefined, boolean]> = [["共通の設定なし", undefined, true], ["定義の既定と同じ(sonnet)", "sonnet", true], ["一覧に在る別の値(haiku)", "haiku", true], ["一覧に無い値", "claude-x-20990101", false]];
for (const [label, rc, listed] of RCS) for (const withAgent of [false, true]) for (const v2 of [false, true]) for (const withModel of [false, true]) {
  test(`移行の道: ${label} × agentId ${withAgent ? "在り" : "無し"} × agents.json ${v2 ? "v2" : "無し"} × 記録の model ${withModel ? "在り(opus)" : "無し"}: 1 回目・2 回目・起こし直し後で固定が変わらない`, async () => {
    await mkdir(join(dir, "p"), { recursive: true });
    const row = { name: "a", path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", ...(withAgent ? { agentId: "claude" } : {}), ...(withModel ? { agentConfig: { model: "opus" } } : {}) } as SavedSession;
    await writeFile(join(dir, "sessions.json"), JSON.stringify([row]));
    if (v2) await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW] }));
    const first = await bootLikeDaemon(dir, rc);
    const v1 = view(first);
    if (withModel) assert.deepEqual([v1.arg, v1.modelListed], ["opus", true], "記録の model が最優先");
    else if (rc === undefined) assert.deepEqual([v1.arg, v1.modelId, v1.modelListed, v1.modelSource], ["sonnet", "sonnet", true, "DEFAULT"], "共通の設定無し = 定義の既定(sonnet)に固定");
    else if (listed) assert.deepEqual([v1.arg, v1.modelId, v1.modelListed, v1.modelSource], [rc, rc, true, "DEFAULT"], "一覧に在る値 = その値のまま既定");
    else assert.deepEqual([v1.arg, v1.modelListed, v1.modelSource], [rc, false, "OVERRIDE"], "一覧に無い値 = このセッションだけの指定");
    await stopAll();
    const second = await bootLikeDaemon(dir, rc);
    assert.deepEqual(view(second), v1, "2 回目");
    await stopAll();
    const third = await bootLikeDaemon(dir, "opus"); // center を起こし直す間に共通の設定を替える
    assert.deepEqual(view(third), v1, "起こし直し後（共通の設定を替えても波及しない）");
  });
}
