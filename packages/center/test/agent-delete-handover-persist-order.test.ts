// #11 AP11-8: 待たずに投げた保存（会話の id）が、引き継ぎの書き込みを旧い行で上書きしない事。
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

test("会話の id の保存が書く途中で待たされても、引き継ぎの書き込みを旧い行で上書きしない（保存は列で、引き継ぎは投げ済みの保存を待つ）", async () => {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z"), mkA("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "w", agentId: "a-1", conversationId: "cw" }, { ...base, name: "x", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  const running = new Set<string>();
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n) });
  await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  // 会話の id（s1）を載せる最初の保存だけ、中身を決めた後（旧い行の写し）で書く前に待たせる
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let onBlocked!: () => void;
  const blocked = new Promise<void>((r) => (onBlocked = r));
  let did = false;
  const store: JsonListStore<SavedSession> = {
    lazy: true,
    load: () => inner.load(),
    async save(items) {
      const snap = typeof items === "function" ? items() : items;
      if (!did && snap.some((r) => r.conversationId === "s1")) { did = true; onBlocked(); await gate; }
      return inner.save(snap);
    },
  };
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  await blocked; // restore で起きた会話の id（s1）が届き、待たずに投げる保存が書く途中で止まっている
  const removing = port.remove("a-2"); // 引き継ぎ（x が a-2 → a-1。file を書いて読み直す）
  await new Promise((r) => setTimeout(r, 100));
  release();
  await removing;
  await mgr.flushPersists(5000);
  assert.equal(one("x").agentId, "a-1", "待たされた保存が、引き継ぎの書いた行を旧い a-2 に戻していない");
  assert.equal(handover.readJournal().entries["a-2"], undefined);
});
