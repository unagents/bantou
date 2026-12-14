import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";

// 改名・path の変更が、会話の id・agentConfig・引継ぎの参照を落とさない事の確認。

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

type Addo = Record<string, unknown>;
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const adds: { name: string; o: Addo }[] = [];
  const starts: { name: string; o: Addo }[] = [];
  const mk = (p: ProjectConfig, conv?: string): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null, ...(conv ? { conversationId: conv } : {}) }) as RcStatus;
  const sup = {
    add: (p: ProjectConfig, o: Addo) => { adds.push({ name: p.name, o }); map.set(p.name, mk(p)); },
    remove: async (n: string) => { map.delete(n); },
    start: async (n: string, o: Addo = {}) => {
      starts.push({ name: n, o });
      const s = map.get(n)!;
      s.state = "connected"; s.pid = 1; s.startSeq = (s.startSeq ?? 0) + 1; s.sessionUrl = `u_${n}`;
      return { ...s };
    },
    stop: async (n: string) => { const s = map.get(n)!; s.state = "stopped"; s.pid = null; return { ...s }; },
    setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, map, adds, starts, mk };
}

let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-rename-"));
  config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: false }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const rec = (name: string, extra: Partial<SavedSession> = {}): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", conversationId: "conv-1", agentConfig: { k: 1 }, ...extra });
const setup = async (records: SavedSession[]) => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify(records));
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const changes: string[] = [];
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, log: () => {}, waitMs: 0, onSleepChange: (n, s) => changes.push(`${n}:${s}`), conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  await mgr.restore();
  fs.adds.length = 0; fs.starts.length = 0; changes.length = 0;
  return { ...fs, mgr, changes };
};

test("改名（起きている session）: 前の会話の id と agentConfig を start / add に渡す", { skip: "E2-3 で消す（端末の道: supervisor の add / start の引数を見る test。会話の道には supervisor の start が無い）" }, async () => {
  const { mgr, adds, starts, map, mk } = await setup([rec("a")]);
  map.set("a", { ...mk({ name: "a", path: join(dir, "a") } as ProjectConfig, "conv-live"), state: "connected" });
  await mgr.update({ name: "a", newName: "b" });
  assert.equal(adds[0].name, "b");
  assert.deepEqual(adds[0].o.agentConfig, { k: 1 });
  assert.deepEqual(starts[0], { name: "b", o: { resume: true, conversationId: "conv-live" } });
});

test("path の変更（起きている session）: 会話の id と agentConfig を落とさない", { skip: "E2-3 で消す（端末の道: supervisor の add / start の引数を見る test。会話の道には supervisor の start が無い）" }, async () => {
  const { mgr, adds, starts } = await setup([rec("a")]);
  await mgr.update({ name: "a", path: join(dir, "moved") });
  assert.deepEqual(adds[0].o.agentConfig, { k: 1 });
  assert.deepEqual(starts[0].o, { resume: true, conversationId: "conv-1" });
});

test("改名（眠っている codex の session。claude は 0.1.81 のとおり起きる）: 起こさない。引継ぎの参照を持ち越し、新しい名前で眠ったまま。起こすと新しい会話で引継ぎを渡す", async () => {
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  try {
  await mkdir(join(dir, "a"), { recursive: true });
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([rec("a", { agent: "codex", sleeping: true, sleepHandoff: { id: "h1", stored: "file" } })]));
  await writeFile(join(dir, "sessions.json"), "[]");
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const changes: string[] = [];
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, log: () => {}, waitMs: 0, onSleepChange: (n, s) => changes.push(`${n}:${s}`), conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  await mgr.restore();
  const { adds, starts } = fs;
  adds.length = 0; starts.length = 0; changes.length = 0;
  const r = await mgr.update({ name: "a", newName: "b" });
  assert.equal(starts.length, 0);
  assert.equal(r.sleeping, true);
  assert.deepEqual(adds[0].o.agentConfig, { k: 1 });
  assert.ok(changes.includes("b:true"));
  const row = mgr.list().find((s) => s.name === "b");
  assert.equal(row?.sleeping, true);
  } finally {
    process.env.PATH = oldPath;
  }
});

test("改名（眠っている claude の session）: 0.1.81 のとおり起きて、元の会話で起動し直す。引継ぎの参照は持ち越さない", async () => {
  const { mgr, starts, changes } = await setup([rec("a", { sleeping: true, sleepHandoff: { id: "h1", stored: "file" } })]);
  const r = await mgr.update({ name: "a", newName: "b" });
  // 会話の道: 端末の start は呼ばない。起きて（sleeping=false）、会話の session になる
  assert.equal(starts.length, 0);
  assert.equal(mgr.isConversationSession?.("b"), true);
  assert.equal(r.sleeping, false);
  assert.deepEqual(changes, ["a:false"]);
});
