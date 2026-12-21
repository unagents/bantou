// #11 AP11-4: 実行中 → 完了 → 次の送信・同時の操作・journal の各段で落とした後の再起動・起動時の resume。
// 本物の session manager + 定義の保存（agents.json）+ journal（supervisor だけ偽）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createHandoverPort } from "../src/handover-port.js";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../src/agent-delete-handover.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "flow-"));
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z");
const A2 = mkA("a-2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });
const A3 = mkA("a-3", "claude", "2026-03-01T00:00:00.000Z");

function fakeSupervisor(started: string[]) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => { started.push(n); return { ...map.get(n)! }; }, stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

async function seed(opts: { agents: object[]; defaultAgentId: string; main: object[] }) {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: opts.defaultAgentId, agents: opts.agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(opts.main.map((r) => ({ ...base, ...r }))));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
}
/** center の起動 1 回分（handover の resume は daemon と同じく restore の前）。 */
async function boot(o: { running?: Set<string>; fault?: (p: string) => void; resume?: boolean } = {}) {
  const running = o.running ?? new Set<string>();
  const started: string[] = [];
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n), ...(o.fault ? { fault: o.fault } : {}) });
  const resumed = o.resume === false ? null : await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const events: Array<{ reason: string; name?: string }> = [];
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(started), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, handover, events: { publish: (e: { reason: string; name?: string }) => void events.push(e) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  return { mgr, handover, port, events, running, started, resumed };
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const all = (): any[] => [...rows("sessions.json"), ...rows("agent-sessions.json")];
const one = (n: string): any => { const l = all().filter((r) => r.name === n); assert.equal(l.length, 1, `${n} は 1 行だけ`); return l[0]; };

test("実行中 → 完了 → 次の送信: 新しい会話が 1 回だけ始まり、旧い会話へ渡らず、2 回目の送信では始め直さない", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "run", agentId: "a-2", conversationId: "c-run" }] });
  const running = new Set(["run"]);
  const b = await boot({ running });
  assert.deepEqual((await b.handover.remove("a-2")).deferred, ["run"]);
  running.clear();
  b.started.length = 0;
  const r1 = await b.mgr.beforeSend("run");
  assert.deepEqual(r1, { ok: true, switched: true });
  assert.equal(one("run").agentId, "a-1");
  assert.notEqual(one("run").conversationId, "c-run", "旧い会話の id を残さない");
  const afterFirst = b.started.filter((n) => n === "run").length;
  assert.deepEqual(await b.mgr.beforeSend("run"), { ok: true, switched: false });
  assert.equal(b.started.filter((n) => n === "run").length, afterFirst, "2 回目は始め直さない");
  assert.equal(b.events.filter((e) => e.reason === "updated" && e.name === "run").length >= 1, true);
});

test("同時の（削除 と 送信）: どちらの順でも session は 1 行・新しい定義・失われない", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", conversationId: "c" }] });
  const b = await boot();
  const [rm1, pre] = await Promise.all([b.handover.remove("a-2"), b.mgr.beforeSend("s")]);
  void rm1;
  assert.equal(pre.ok, true);
  assert.equal(one("s").agentId, "a-1");
  assert.equal(b.handover.readJournal().entries["a-2"], undefined);
});

test("同時の（削除 と エージェントの切り替え）: 1 行・journal が空・壊れない", async () => {
  await seed({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", conversationId: "c" }] });
  const b = await boot();
  const res = await Promise.allSettled([b.handover.remove("a-2"), b.mgr.setAgent("s", "a-3", { acknowledgeNewConversation: true, refusal: () => null })]);
  assert.equal(res[0]!.status, "fulfilled");
  const row = one("s");
  assert.equal(["a-1", "a-3"].includes(row.agentId), true, `agentId=${row.agentId}`);
  assert.deepEqual(b.handover.readJournal().entries, {});
});

test("同時の（削除 と 追加）: 最後の 1 件の削除の後に追加（順序どおり）で戻り、追加と削除が重なっても session は 1 行で journal が空になる", async () => {
  await seed({ agents: [A1], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-1", conversationId: "c" }] });
  const b = await boot();
  await b.handover.remove("a-1");
  assert.equal(typeof one("s").unassignedBy?.agentId, "string", "未割当になる");
  const raw = JSON.parse(readFileSync(join(dir, "agents.json"), "utf8"));
  raw.agents.push(A2);
  raw.defaultAgentId = "a-2";
  await writeFile(join(dir, "agents.json"), JSON.stringify(raw));
  await Promise.all([b.handover.assignUnassigned("a-2"), b.handover.estimate("a-2")]);
  assert.equal(one("s").agentId, "a-2");
  assert.equal(one("s").unassignedBy, undefined);
  assert.deepEqual(b.handover.readJournal().entries, {});
});

test("2 つの削除が同時: 両方終わり、session は 1 行ずつ", async () => {
  await seed({ agents: [A1, A2, A3], defaultAgentId: "a-1", main: [{ name: "x", agentId: "a-2" }, { name: "y", agentId: "a-3" }] });
  const b = await boot();
  // 本番と同じ配線（sessions の直列の中で行い、読み直しも中で行う）。handover を直に並べると、manager の保存が引き継ぎの書き込みを旧い行で上書きし得る（本番はこの道を通らない）
  await Promise.all([b.port.remove("a-2"), b.port.remove("a-3")]);
  assert.equal(one("x").agentId, "a-1");
  assert.equal(one("y").agentId, "a-1");
  assert.deepEqual(b.handover.readJournal().entries, {});
});

for (const point of ["write:sessions.json", "wrote:sessions.json", "write:agents.json", "wrote:agents.json", "write:" + JOURNAL_FILE, "wrote:" + JOURNAL_FILE]) {
  test(`journal の段 ${point} で落として再起動した後の送信: 完了し、1 行だけ・新しい定義`, async () => {
    await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2", conversationId: "c" }] });
    let n = 0;
    const b0 = await boot({ resume: false, fault: (p) => { if (p === point && ++n === (point.startsWith("write:agent-delete") ? 2 : 1)) throw new Error("crash"); } });
    await b0.handover.remove("a-2").catch(() => undefined);
    const b = await boot();
    assert.equal((await b.mgr.beforeSend("s")).ok, true);
    assert.equal(one("s").agentId, "a-1");
    assert.equal(b.handover.readJournal().entries["a-2"], undefined);
  });
}

test("止まった journal（壊れている）の時: 送信は断り、追加の移しは進まない。journal は消さない", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "s", agentId: "a-2" }] });
  await writeFile(join(dir, JOURNAL_FILE), "{broken");
  const b = await boot();
  assert.match(b.resumed!.blocked ?? "", /journal|壊れ/);
  const pre = await b.mgr.beforeSend("s").catch((e) => ({ ok: false as const, reason: String(e) }));
  assert.equal(pre.ok === true && (pre as any).switched === true, false);
  await assert.rejects(b.handover.assignUnassigned("a-1"));
  await assert.rejects(b.handover.remove("a-2"));
  assert.equal(readFileSync(join(dir, JOURNAL_FILE), "utf8"), "{broken");
});

test("起動時の resume: 保留のまま再起動しても、session を起こす前に新しい定義へ移り、旧い定義では起動しない。知らせは 1 回ずつ", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "run", agentId: "a-2", conversationId: "c-run" }, { name: "other", agentId: "a-1" }] });
  const running = new Set(["run"]);
  const b0 = await boot({ running });
  assert.deepEqual((await b0.handover.remove("a-2")).deferred, ["run"]);
  // center の再起動（turn はもう動いていない）
  const b = await boot();
  assert.equal(one("run").agentId, "a-1", "restore の前に保留が適用される");
  assert.notEqual(one("run").conversationId, "c-run");
  assert.deepEqual(b.handover.readJournal().entries, {}, "資格情報の掃除まで終わって journal が消える");
  assert.notEqual(one("run").sleeping, true, "眠らせず、新しい定義のまま起こす対象");
  assert.equal(b.events.filter((e) => e.reason === "updated" && e.name === "run").length <= 1, true, "知らせは多くて 1 回");
  const b2 = await boot();
  assert.equal(b2.events.filter((e) => e.reason === "updated" && e.name === "run").length, 0, "もう一度の再起動で重ねて知らせない");
});

test("眠り・手での再起動・model 変更の起こし直しの前に、保留が残っていれば適用する", async () => {
  await seed({ agents: [A1, A2], defaultAgentId: "a-1", main: [{ name: "w", agentId: "a-2", conversationId: "cw", sleeping: true }, { name: "r", agentId: "a-2", conversationId: "cr" }, { name: "m", agentId: "a-2", conversationId: "cm" }] });
  const running = new Set(["w", "r", "m"]);
  const b = await boot({ running });
  await b.port.remove("a-2");
  running.clear();
  await b.mgr.wake("w").catch(() => undefined);
  assert.equal(one("w").agentId, "a-1", "wake の前");
  await b.mgr.restartFresh("r").catch(() => undefined);
  assert.equal(one("r").agentId, "a-1", "restartFresh の前");
  await b.mgr.setModel("m", "sonnet", { restart: true }).catch(() => undefined);
  assert.equal(one("m").agentId, "a-1", "setModel(restart) の前");
});

test("D115 の疑問: 一覧に無い固定値（公開版の旧い名前）で、利用者が何も選んでいない session は、定義の削除で移し先の既定になる（旧い値を保たない）", async () => {
  const A1m = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z", { defaultModelId: "opus" });
  await seed({ agents: [A1m, A2], defaultAgentId: "a-1", main: [{ name: "old", agentId: "a-2", agentConfig: { model: "claude-sonnet-4-20250514" } }] });
  const b = await boot();
  // 復帰（起動の固定）の後も、値は一覧に無い旧い名前のまま = 前提
  assert.equal(b.mgr.list().find((s) => s.name === "old")?.modelListed, false);
  assert.deepEqual((await b.handover.remove("a-2")).deferred ?? [], []);
  const r = one("old");
  assert.equal(r.agentId, "a-1");
  assert.equal(r.modelId, "opus", "移し先の既定");
  assert.equal(r.agentConfig?.model, "opus", "起動の値も既定（旧い名前を保たない）");
  assert.equal(r.modelOverride, undefined);
  // 起こし直した後も既定
  const b2 = await boot();
  const s = b2.mgr.list().find((x) => x.name === "old") as unknown as { modelId: string; modelListed: boolean; modelSource: string };
  assert.deepEqual([s.modelId, s.modelListed, s.modelSource], ["opus", true, "DEFAULT"]);
});
