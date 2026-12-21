// #11 AP11-12: 守りの test。外すと落ちる所だけを見る。
// (1) 引き継ぎの間、直列の外からの保存を待たせる所（persistHolds）  (2) 保存の側で同じ名前の行を 1 つに畳む所（collapseSessionRows）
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
  dir = await mkdtemp(join(base, "guard-"));
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, createdAt: string, kind = "claude") => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo" });
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const base = () => ({ path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" });

function mkMgr(handover: ReturnType<typeof createAgentDeleteHandover>, journalReadable: () => boolean, probe?: (p: () => Promise<void>) => void) {
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store: JsonListStore<SavedSession> = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({
    config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, testPersistProbe: probe,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] },
    handover: { ...handover, readJournal: () => { if (!journalReadable()) throw new Error("journal 不可"); return handover.readJournal(); } },
  } as never);
  mgrs.push(mgr as never);
  return mgr;
}

test("hold: 引き継ぎの書き込みの途中で直列の外から保存を起こしても、引き継ぎの結果が残る", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z"), mkA("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base(), name: "x", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  let persist: (() => Promise<void>) | null = null;
  let fired: Promise<void> | null = null;
  const handover = createAgentDeleteHandover({ dir, fault: (p) => { if (p === "wrote:sessions.json" && persist && !fired) fired = persist(); } });
  const mgr = mkMgr(handover, () => true, (p) => { persist = p; });
  await mgr.restore();
  const port = createHandoverPort(handover, () => mgr);
  await port.remove("a-2");
  assert.ok(fired, "引き継ぎの途中で保存を起こした");
  await (fired as Promise<void>).catch(() => undefined);
  await mgr.flushPersists(5000);
  const x = rows("sessions.json").filter((r) => r.name === "x");
  assert.equal(x.length, 1);
  assert.equal(x[0].agentId, "a-1", "旧い a-2 の行で上書きされていない");
});

test("collapse: 2 つの file に同じ名前の行が在り、記録の読み取り時は journal が読めなかった形から、保存の後は 1 つだけ残る", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z", "codex"), mkA("a-2", "2026-02-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base(), name: "x", agentId: "a-2" }, { ...base(), name: "y", agentId: "a-2" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  let failAt: string | null = null;
  const handover = createAgentDeleteHandover({ dir, fault: (p) => { if (failAt && p === failAt) throw new Error(`fault ${p}`); } });
  const m1 = mkMgr(handover, () => true);
  await m1.restore();
  failAt = "write:sessions.json"; // agent-sessions.json に移した後、sessions.json から外す前で落ちる（種類が替わる移しの途中）
  await createHandoverPort(handover, () => m1).remove("a-2").catch(() => undefined);
  failAt = null;
  // center が落ちた形のまま次の起動へ進む（ここで mgr.stop すると利用者の stop として保存が走り、畳みが先に効いて前提が崩れる）
  const dup = [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === "x");
  assert.equal(dup.length, 2, "前提: 2 つの file に同じ名前の行が在る");
  assert.ok(handover.readJournal().entries["a-2"], "前提: journal が残っている");
  // 起動の時は journal を読めず（読む側の畳みが効かず）、保存の時には読める
  let readable = false;
  const m2 = mkMgr(handover, () => readable);
  await m2.restore();
  readable = true;
  await m2.create({ name: "zz", path: join(dir, "zz") }).catch(() => undefined); // 保存を起こす
  await m2.flushPersists(5000);
  const after = [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === "x");
  assert.equal(after.length, 1, "保存の側の畳みで 1 つだけ残る");
});
