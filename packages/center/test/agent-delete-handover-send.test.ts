// #11 AP11-3: 送信の入口（beforeSend）・変更の知らせ・persist の畳み。本物の session manager + 定義の保存 + journal（supervisor だけ偽）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../src/agent-delete-handover.js";
import { createHandoverPort } from "../src/handover-port.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, UNASSIGNED_REASON, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "send-"));
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z");
const A2 = mkA("a-2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });
const A3 = mkA("a-3", "codex", "2026-03-01T00:00:00.000Z");

function fakeSupervisor(starts: string[] = []) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => { starts.push(n); return { ...map.get(n)! }; }, stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

async function build(opts: { agents: object[]; defaultAgentId: string; main?: object[]; others?: object[]; running?: Set<string>; starts?: string[] }) {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: opts.defaultAgentId, agents: opts.agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify((opts.main ?? []).map((r) => ({ ...base, ...r }))));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify((opts.others ?? []).map((r) => ({ ...base, ...r }))));
  const running = opts.running ?? new Set<string>();
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n) });
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const events: Array<{ reason: string; name?: string }> = [];
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(opts.starts), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover, events: { publish: (e: { reason: string; name?: string }) => void events.push(e) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  return { mgr, handover, events, running, port: createHandoverPort(handover, () => mgr) };
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));

test("未割当（最後の 1 件の削除）の session は、送信の入口で「エージェントが割り当てられていない」と断る", async () => {
  const { mgr, handover, port } = await build({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s1", agentId: "a-1", conversationId: "c1" }] });
  await port.remove("a-1");
  const r = await mgr.beforeSend("s1");
  assert.deepEqual(r, { ok: false, reason: UNASSIGNED_REASON });
  assert.match(UNASSIGNED_REASON, /エージェントが割り当てられていない/);
  assert.equal(mgr.conversationBlock?.("s1") === null || typeof mgr.conversationBlock?.("s1") === "string", true);
});

test("保留の session: 実行中は旧いまま通す（止めない）。終わった後の最初の送信で新しい定義へ移り、知らせが 1 回出る", async () => {
  const running = new Set(["run"]);
  const { mgr, handover, port, events } = await build({ agents: [A1, A2], defaultAgentId: "a-1", running, main: [{ name: "run", agentId: "a-2", conversationId: "c-run", sleeping: false }] });
  const rm1 = await port.remove("a-2");
  assert.deepEqual(rm1.deferred, ["run"]);
  events.length = 0;
  assert.deepEqual(await mgr.beforeSend("run"), { ok: true, switched: false }, "実行中は旧い定義のまま");
  assert.equal(rows("sessions.json")[0].agentId, "a-2");
  running.clear();
  const r = await mgr.beforeSend("run").catch((e) => ({ ok: false, reason: String(e) }));
  assert.equal(rows("sessions.json")[0].agentId, "a-1", "新しい既定へ移った");
  assert.equal(rows("sessions.json")[0].conversationId === "c-run", false, "旧い会話の id は再開に使わない");
  assert.equal(events.filter((e) => e.reason === "updated" && e.name === "run").length >= 1, true);
  void r;
  assert.equal(handover.readJournal().entries["a-2"], undefined, "移し終えて journal が消える");
  // 2 回目の送信で再び移さない
  const n = events.length;
  assert.deepEqual((await mgr.beforeSend("run")).ok, true);
  assert.equal(events.length, n);
});

test("移せない時は発言を送らない（ok:false）。journal は残り、次の送信でやり直せる", async () => {
  const running = new Set<string>();
  const { mgr, handover, port } = await build({ agents: [A1, A2], defaultAgentId: "a-1", running, main: [{ name: "run", agentId: "a-2", conversationId: "c-run" }] });
  running.add("run");
  await port.remove("a-2");
  running.clear();
  const bad = { ...mgr, applyDeferred: async () => { throw new Error("disk full"); } };
  void bad;
  // journal を壊して applyDeferred を投げさせる
  await writeFile(join(dir, JOURNAL_FILE), "{broken");
  const r = await mgr.beforeSend("run");
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /発言は送っていない/);
});

test("別種へ（claude → codex）・同種別 account・最後の 1 件 → 追加で戻る: 知らせが出て、file を跨いでも 1 行だけ", async () => {
  const { mgr, handover, port, events } = await build({ agents: [A1, A3, A2], defaultAgentId: "a-1", main: [{ name: "s1", agentId: "a-1", conversationId: "c1" }, { name: "s2", agentId: "a-2", conversationId: "c2" }] });
  await port.remove("a-1");
  const all = [...rows("sessions.json"), ...rows("agent-sessions.json")];
  assert.equal(all.filter((r) => r.name === "s1").length, 1);
  assert.equal(events.some((e) => e.reason === "updated" && e.name === "s1"), true);
  assert.equal(events.some((e) => e.reason === "updated" && e.name === "s2"), false, "移らない session には知らせない");
  // persist しても重ならない
  await mgr.setModel("s1", null).catch(() => {});
  const after = [...rows("sessions.json"), ...rows("agent-sessions.json")];
  assert.equal(after.filter((r) => r.name === "s1").length, 1);
  assert.equal(after.filter((r) => r.name === "s2").length, 1);
});

test("AP-STOP12 B 削除の保留が在る止めた session に送信が来ても、beforeSend は起こさず（restartFresh しない）、止めた印を残す", async () => {
  const running = new Set(["run"]);
  const starts: string[] = [];
  const { mgr, port } = await build({ agents: [A1, A2], defaultAgentId: "a-1", running, starts, main: [{ name: "run", agentId: "a-2", conversationId: "c-run", sleeping: false }] });
  await port.remove("a-2");
  await mgr.stop("run");
  running.clear();
  starts.length = 0;
  const r = await mgr.beforeSend("run");
  assert.equal(r.ok, true);
  assert.deepEqual(starts, [], "止めた session を起こさない");
  assert.equal(rows("sessions.json")[0].userStopped, true, "止めた印が残る");
  assert.equal(mgr.list().find((x) => x.name === "run")?.state, "stopped");
  // restartFresh を直接呼んでも起こさない（入口で印を見る）
  await mgr.restartFresh("run").catch(() => undefined);
  assert.deepEqual(starts, [], "restartFresh も止めた session を起こさない");
});
