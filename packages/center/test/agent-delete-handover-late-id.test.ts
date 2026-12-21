// #11 AP11-9: 待たずに投げた保存（会話の id）が、引き継ぎの書き込みを旧い行で上書きしない事。
// 保存の書き込みの途中で待たせる差し替え（store）で、負荷や時間に頼らず「保存が書く前に引き継ぎが書く」順を必ず作る。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createHandoverPort } from "../src/handover-port.js";
import { createAgentDeleteHandover } from "../src/agent-delete-handover.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, type JsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "persist-order-"));
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, createdAt: string) => ({ id, name: id, kind: "claude", createdAt, home: "own", method: null, color: "indigo" });
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const one = (n: string): any => { const l = [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === n); assert.equal(l.length, 1); return l[0]; };


async function boot() {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z"), mkA("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "x", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  for (const h of ["a-1", "a-2"]) { await mkdir(join(dir, "agent-homes", h), { recursive: true }); await writeFile(join(dir, "agent-homes", h, ".bantou-own-login"), ""); }
  const hooks: { beforeRemoveHome?: () => Promise<void> } = {};
  const handover = createAgentDeleteHandover({ dir, beforeRemoveHome: async () => { await hooks.beforeRemoveHome?.(); } });
  await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  return { handover, mgr: mgr as any, hooks, port: createHandoverPort(handover, () => mgr) };
}
const until = async (f: () => boolean, ms = 5000): Promise<void> => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); };

test("旧いエージェントの会話の id が、引き継ぎの後に遅れて届いても、新しい定義の再開用の id に書かれない（履歴にだけ残る）", async () => {
  const { mgr, port } = await boot();
  await until(() => one("x").conversationId === "s1");
  assert.equal(one("x").conversationId, "s1", "前提: 旧い定義の起動の id を書いている");
  await port.remove("a-2"); // x: a-2 → a-1。旧い起動（a-2 の物）はまだ動いている
  const moved = one("x");
  assert.equal(moved.agentId, "a-1");
  assert.equal(moved.conversationId, undefined);
  assert.equal(moved.previousSessions[0].providerSessionId, "s1", "旧い id は履歴に残る");
  // 旧い起動へ /clear を送る → 新しい id（s-clear）が遅れて届く
  await mgr.conversationSend("x", "/clear");
  await new Promise((r) => setTimeout(r, 700));
  await mgr.flushPersists(5000);
  const after = one("x");
  assert.equal(after.conversationId, undefined, "旧い起動の遅れた id を新しい定義の再開用に書いていない");
  assert.equal(after.agentId, "a-1");
  assert.deepEqual(after.previousSessions.map((p: any) => [p.agentId, p.kind, p.providerSessionId]), [["a-2", "claude", "s1"], ["a-2", "claude", "s-clear"]], "遅れた id も履歴には残る");
});

test("引き継ぎの中から保存を待っても固まらない（上限の時間で戻る）", async () => {
  const { mgr, hooks, port } = await boot();
  await until(() => one("x").conversationId === "s1");
  let waited = -1;
  hooks.beforeRemoveHome = async () => { const t = Date.now(); await mgr.flushPersists(300); waited = Date.now() - t; };
  const t0 = Date.now();
  await Promise.race([port.remove("a-2"), new Promise((_, rej) => setTimeout(() => rej(new Error("固まった")), 8000))]);
  assert.ok(Date.now() - t0 < 8000);
  assert.ok(waited >= 0 && waited < 3000, `flushPersists が上限の時間で戻る: ${waited}ms`);
  assert.equal(one("x").agentId, "a-1");
});
