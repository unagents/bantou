// #11 AP11-15: 読み直しの失敗の後の、会話の id。
// (元) AP11-9: 待たずに投げた保存（会話の id）が、引き継ぎの書き込みを旧い行で上書きしない事。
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
afterEach(async () => { for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await rm(dir, { recursive: true, force: true }); });

const mkA = (id: string, createdAt: string) => ({ id, name: id, kind: "claude", createdAt, home: "own", method: null, color: "indigo" });
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const one = (n: string): any => { const l = [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === n); assert.equal(l.length, 1); return l[0]; };


const failing = { on: false, after: 0 };
let loads = 0;
async function boot() {
  failing.on = false; loads = 0;
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z"), mkA("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "x", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  for (const h of ["a-1", "a-2"]) { await mkdir(join(dir, "agent-homes", h), { recursive: true }); await writeFile(join(dir, "agent-homes", h, ".bantou-own-login"), ""); }
  const hooks: { beforeRemoveHome?: () => Promise<void> } = {};
  const handover = createAgentDeleteHandover({ dir, beforeRemoveHome: async () => { await hooks.beforeRemoveHome?.(); } });
  await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const store: JsonListStore<SavedSession> = { lazy: true, load: async () => { if (failing.on && loads++ >= failing.after) throw new Error("load boom"); return inner.load(); }, save: (i) => inner.save(i) } as never;
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover: { readJournal: () => handover.readJournal(), applyDeferred: (n: string) => handover.applyDeferred(n) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  return { handover, mgr: mgr as any, hooks, port: createHandoverPort(handover, () => mgr) };
}
const until = async (f: () => boolean, ms = 5000): Promise<void> => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25)); };


test("読み直しの失敗の後に新しい会話の id が届くと、次の保存で残る（新しい定義の起動）", async () => {
  const { mgr, port } = await boot();
  await until(() => one("x").conversationId === "s1");
  failing.on = true; loads = 0;
  await port.remove("a-2").then(() => assert.fail("読み直しの失敗で断るはず"), (e: Error) => assert.match(String(e.message), /読み直せない|boom/));
  failing.on = false;
  // 新しい定義で起動し直し、その会話で新しい id（/clear）が届く
  await mgr.restartFresh("x");
  await until(() => one("x").conversationId === "s1");
  await mgr.conversationSend("x", "/clear");
  await until(() => one("x").conversationId === "s-clear");
  await mgr.flushPersists(5000);
  const after = one("x");
  assert.equal(after.agentId, "a-1", "引き継ぎの移りは file の値");
  assert.equal(after.conversationId, "s-clear", "新しい id が次の保存で残る");
});

test("読み直しの失敗の後に旧い定義の起動の id が届いても捨てる（履歴にだけ残る）", async () => {
  const { mgr, port } = await boot();
  await until(() => one("x").conversationId === "s1");
  failing.on = true; loads = 0;
  await port.remove("a-2").then(() => assert.fail("読み直しの失敗で断るはず"), () => undefined);
  failing.on = false;
  await mgr.conversationSend("x", "/clear"); // 旧い起動へ
  await new Promise((r) => setTimeout(r, 700));
  await mgr.flushPersists(5000);
  const after = one("x");
  assert.equal(after.agentId, "a-1");
  assert.equal(after.conversationId, undefined, "旧い起動の id は残さない");
  assert.equal(after.previousSessions.some((p: any) => p.providerSessionId === "s1"), true);
});
