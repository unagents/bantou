// #11 AP11-11: 引き継ぎの途中の失敗（各段の書き込みの失敗）と、保存の保留・畳み。時間や負荷に頼らず、差し替えで失敗させる。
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
  dir = await mkdtemp(join(base, "failure-"));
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


const base = () => ({ path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" });
async function seed(extra: Partial<{ failLoad: () => boolean }> = {}) {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [mkA("a-1", "2026-01-01T00:00:00.000Z"), mkA("a-2", "2026-02-01T00:00:00.000Z"), mkA("a-3", "2026-03-01T00:00:00.000Z")] }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base(), name: "x", agentId: "a-2" }, { ...base(), name: "y", agentId: "a-1" }, { ...base(), name: "z", agentId: "a-3" }]));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  let failAt: string | null = null;
  const handover = createAgentDeleteHandover({ dir, fault: (p) => { if (failAt && p === failAt) throw new Error(`fault ${p}`); } });
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const store: JsonListStore<SavedSession> = { lazy: true, load: async () => { if (extra.failLoad?.()) throw new Error("load boom"); return inner.load(); }, save: (items) => inner.save(typeof items === "function" ? items() : items) };
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover: { readJournal: () => handover.readJournal(), applyDeferred: (n: string) => handover.applyDeferred(n), settle: () => handover.settle() } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  return { handover, mgr, port, failAt: (p: string | null) => { failAt = p; } };
}

test("1: sessions.json を書いた後（agents.json の書き込み）で失敗しても、手元の記録を読み直す。次の保存が旧い行で上書きしない", async () => {
  const t = await seed();
  t.failAt("write:agents.json");
  await assert.rejects(t.port.remove("a-2"), /fault write:agents\.json/);
  t.failAt(null);
  assert.equal(one("x").agentId, "a-1", "失敗の前に file は移っている");
  await t.mgr.create({ name: "zz", path: join(dir, "zz") }).catch(() => undefined); // 保存を起こす
  await t.mgr.flushPersists(5000);
  assert.equal(one("x").agentId, "a-1", "失敗の後の保存が、旧い a-2 に戻していない");
});

test("1: 書き込みの各段で失敗しても、後の保存が file の行を戻さない", async () => {
  for (const point of ["write:agent-sessions.json", "wrote:agent-sessions.json", "write:agents.json", "wrote:agents.json"]) {
    await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
    for (const m of mgrs.splice(0)) for (const s of m.list()) await m.stop(s.name).catch(() => undefined);
    const t = await seed();
    t.failAt(point);
    await t.port.remove("a-2").catch(() => undefined);
    t.failAt(null);
    const before = JSON.stringify(rows("sessions.json").map((r) => [r.name, r.agentId]).sort());
    await t.mgr.create({ name: "zz", path: join(dir, "zz") }).catch(() => undefined);
    await t.mgr.flushPersists(5000);
    const after = JSON.stringify(rows("sessions.json").filter((r) => r.name !== "zz").map((r) => [r.name, r.agentId]).sort());
    assert.equal(after, before, `${point}: 保存が行を戻していない`);
  }
});

test("1: 読み直しも失敗した時は、保存の列を旧い行で進めず、理由を返す", async () => {
  let failLoad = false;
  const t = await seed({ failLoad: () => failLoad });
  t.failAt("write:agents.json");
  failLoad = true;
  await assert.rejects(t.port.remove("a-2"), /fault write:agents\.json/);
  t.failAt(null);
  const snap = JSON.stringify(rows("sessions.json"));
  await assert.rejects(t.mgr.create({ name: "zz", path: join(dir, "zz") }), /読み直せていない|load boom/);
  assert.equal(JSON.stringify(rows("sessions.json")), snap, "旧い行で書いていない");
});

test("2: 止まった journal が在る時、次の削除の入口で続きを終えてから進む", async () => {
  const t = await seed();
  t.failAt("write:agents.json");
  await t.port.remove("a-2").catch(() => undefined);
  t.failAt(null);
  assert.ok(t.handover.readJournal().entries["a-2"], "止まっている");
  await t.port.remove("a-3");
  assert.equal(t.handover.readJournal().entries["a-2"], undefined, "前の削除の続きが終わっている");
  const ids = JSON.parse(readFileSync(join(dir, "agents.json"), "utf8")).agents.map((a: any) => a.id);
  assert.deepEqual(ids, ["a-1"]);
});

test("2: 続きが失敗する間は、次の削除を理由つきで断る", async () => {
  const t = await seed();
  t.failAt("write:agents.json");
  await t.port.remove("a-2").catch(() => undefined);
  await assert.rejects(t.port.remove("a-3"), /前の削除の続きを終えられない/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "agents.json"), "utf8")).agents.map((a: any) => a.id), ["a-1", "a-2", "a-3"].filter((x) => x !== "x"));
});

test("2: 起動の入口は、journal に関わる session だけ続きを終え、続きが失敗する間は断る", async () => {
  const t = await seed();
  t.failAt("write:agents.json");
  await t.port.remove("a-2").catch(() => undefined);
  await assert.rejects(t.mgr.settleFor("x"), /止まっている削除の続きを終えるまで起動しない/);
  await t.mgr.settleFor("y"); // 関わらない session は断らない
  t.failAt(null);
  await t.mgr.settleFor("x");
  assert.equal(t.handover.readJournal().entries["a-2"], undefined);
});

