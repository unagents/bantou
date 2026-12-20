// #11 AP11-5: 残りの test。(a) 一時チャット→main の送信の入口 (b) 区切りが再起動をまたいでも 1 回 (c) 止まった journal の時の setAgent (d) 知らせは移った session ごとに 1 回。
// 本物の session manager（conversationView 有効）+ 定義の保存 + journal。supervisor だけ偽。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createHandoverPort } from "../src/handover-port.js";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../src/agent-delete-handover.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, UNASSIGNED_REASON, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "view-"));
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z");
const A2 = mkA("a-2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

async function seed(o: { agents: object[]; defaultAgentId: string; main: object[] }) {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: o.defaultAgentId, agents: o.agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(o.main.map((r) => ({ ...base, ...r }))));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
}
/** center の起動 1 回分（conversationView 有効）。 */
async function boot(running = new Set<string>()) {
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n) });
  await handover.resume();
  const config = parseConfig({ conversationView: true, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const events: Array<{ reason: string; name?: string }> = [];
  const agents = JSON.parse(readFileSync(join(dir, "agents.json"), "utf8")).agents as Array<{ id: string; kind: string; defaultModelId?: string }>;
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, namedAgentInfo: (id: string) => agents.find((a) => a.id === id) ?? null, handover, events: { publish: (e: { reason: string; name?: string }) => void events.push(e) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  return { mgr, handover, port, events, running };
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const migratedDividers = (mgr: any, name: string): number => {
  const c = mgr.conversationOf?.(name);
  if (!c) return -1;
  return (c.hub.page(name, { latest: true }, 500).events as any[]).filter((x) => (x.event ?? x).kind === "divider" && (x.event ?? x).reason === "migrated").length;
};
const until = async (f: () => boolean, what: string, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) assert.fail(`待っても来ない: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const tick = () => new Promise((r) => setTimeout(r, 50));

test("(a) 一時チャット → main の送信は、保留の適用と未割当の断りを通る。断られた時は一時チャットの側に失敗が出る", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "run", agentId: "a-2", conversationId: "c-run", conversation: true }] });
  const running = new Set(["run"]);
  const { mgr, handover, port } = await boot(running);
  await port.remove("a-2");
  running.clear();
  assert.ok(mgr.temp, "一時チャットの入口がある");
  const key = "run#temp";
  const p1 = mgr.temp!.sendToMain.request({ session: "run", key, text: "hello" });
  const ask = mgr.temp!.sendToMain.pending(key)[0]!;
  await mgr.temp!.sendToMain.answer(ask.askId, "send", { kind: "web" } as never);
  await p1.catch(() => undefined);
  assert.equal(rows("sessions.json")[0].agentId, "a-1", "送信の入口で保留が適用され、新しい既定へ移った");
  assert.equal(handover.readJournal().entries["a-2"], undefined);
  // 未割当（最後の 1 件）→ 断り（前の manager は止めてから、同じ dir を作り直す）。移った後に起こし直した会話の id の保存が済んでから止める
  // （遅れた保存が、作り直した sessions.json を前の一覧で上書きすると、下の s1 が居なくなる）
  await until(() => rows("sessions.json")[0].conversationId === "s1", "新しい会話の id の保存");
  for (const m of mgrs.splice(0)) {
    for (const x of m.list()) await m.stop(x.name).catch(() => undefined);
    await (m as unknown as { flushPersists(ms: number): Promise<void> }).flushPersists(5000);
  }
  await seed({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s1", agentId: "a-1", conversationId: "c1", conversation: true }] });
  await rm(join(dir, JOURNAL_FILE), { force: true });
  const b = await boot();
  await b.port.remove("a-1");
  assert.deepEqual(await b.mgr.beforeSend("s1"), { ok: false, reason: UNASSIGNED_REASON });
  const k2 = "s1#temp";
  const p2 = b.mgr.temp!.sendToMain.request({ session: "s1", key: k2, text: "hi" });
  const ask2 = b.mgr.temp!.sendToMain.pending(k2)[0]!;
  await b.mgr.temp!.sendToMain.answer(ask2.askId, "send", { kind: "web" } as never);
  const out = await p2;
  assert.notEqual(out.status, "sent", "未割当の main へは送らない");
  assert.match(JSON.stringify(out), /エージェントが割り当てられていない/);
  assert.match(UNASSIGNED_REASON, /エージェントが割り当てられていない/);
});

test("(b) divider{migrated} は再起動をまたいでも 1 回（conversationView 有効）", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s2", agentId: "a-2", conversationId: "c2", conversation: true }] });
  const running = new Set(["s2"]);
  const a = await boot(running);
  await a.port.remove("a-2");
  running.clear();
  const r1 = await a.mgr.beforeSend("s2");
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(migratedDividers(a.mgr, "s2"), 1, "移した直後に 1 回");
  await a.mgr.beforeSend("s2");
  await a.mgr.noteConversation("s2", "c2-next");
  assert.equal(migratedDividers(a.mgr, "s2"), 1, "送信・読み直しを重ねても 1 回");
  for (const x of a.mgr.list()) await a.mgr.stop(x.name).catch(() => undefined);
  const b = await boot();
  await b.mgr.beforeSend("s2");
  assert.ok(migratedDividers(b.mgr, "s2") <= 1, "再起動後に 2 重にならない");
  assert.equal(rows("sessions.json").filter((x) => x.name === "s2").length, 1);
});

test("(c) 止まった（壊れた）journal の時の setAgent は、断るか、journal を壊さずに替える", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s3", agentId: "a-2", conversationId: "c3", conversation: true, sleeping: true }] });
  const { mgr } = await boot();
  await writeFile(join(dir, JOURNAL_FILE), "{broken");
  const before = readFileSync(join(dir, JOURNAL_FILE), "utf8");
  const r = await mgr.setAgent("s3", "a-1", { refusal: () => null }).then((x) => ({ ok: true as const, x }), (e: Error) => ({ ok: false as const, msg: e.message }));
  assert.equal(readFileSync(join(dir, JOURNAL_FILE), "utf8"), before, "止まった journal を setAgent が書き換えない");
  const all = [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((x) => x.name === "s3");
  assert.equal(all.length, 1, "1 行だけ");
  if (r.ok) assert.equal(all[0].agentId, "a-1"); else assert.equal(all[0].agentId, "a-2", `断った時は変えない: ${r.msg}`);
});

test("(d) 変更の知らせは、移った session ごとに 1 回", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "x1", agentId: "a-2", conversationId: "c1", conversation: true }, { name: "x2", agentId: "a-2", conversationId: "c2", conversation: true }, { name: "y", agentId: "a-1", conversationId: "c3", conversation: true }] });
  const { mgr, port, events } = await boot();
  events.length = 0;
  await port.remove("a-2");
  await mgr.noteConversation("y", "c3-next");
  await tick();
  const n = (name: string) => events.filter((e) => e.reason === "updated" && e.name === name).length;
  assert.equal(n("x1"), 1);
  assert.equal(n("x2"), 1);
  assert.equal(n("y"), 0);
});
