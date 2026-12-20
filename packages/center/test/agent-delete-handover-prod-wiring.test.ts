// #11 AP11-6: 本番と同じ配線（createHandoverPort）で、削除 → sessions の保存。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../src/agent-delete-handover.js";
import { createHandoverPort } from "../src/handover-port.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

import { fakeCodexOnPath } from "./helpers/handover-center.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
let dir: string;
/** host の codex は使わない（版の確かめは PATH の先頭の偽物、会話の子は fixtures の偽の app-server）。 */
let restorePath: () => void = () => undefined;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "prodwire-"));
  restorePath = fakeCodexOnPath(dir, "usable");
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { restorePath(); for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z");
const A2 = mkA("a-2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });
const A3 = mkA("a-3", "codex", "2026-03-01T00:00:00.000Z");

/** start / stop を数える stub。 */
function countingSupervisor(calls: { start: string[]; stop: string[] }) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => { calls.start.push(n); return { ...map.get(n)! }; }, stop: async (n: string) => { calls.stop.push(n); return { ...map.get(n)! }; }, setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

async function seed(agents: object[], defaultAgentId: string, main: object[]) {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId, agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(main.map((r) => ({ ...base, ...r }))));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
}
/** center の起動 1 回分（daemon と同じ順: handover.resume → restore。port は daemon と同じ createHandoverPort）。 */
async function boot(o: { running?: Set<string>; applyFails?: boolean } = {}) {
  const running = o.running ?? new Set<string>();
  const calls = { start: [] as string[], stop: [] as string[] };
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n) });
  await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: countingSupervisor(calls), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] }, handover: { ...handover, applyDeferred: (n: string) => (o.applyFails ? Promise.reject(new Error("適用できない")) : handover.applyDeferred(n)) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  return { mgr, handover, port, calls, running };
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const named = (n: string): any[] => [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === n);

test("削除（種類が替わる claude → codex）の後の保存: 旧い行が戻らず、名前は 1 つだけ", async () => {
  await seed([A1, A3], "a-3", [{ name: "s", agentId: "a-1", conversationId: "c" }]);
  const b = await boot();
  await b.port.remove("a-1");
  await b.mgr.noteConversation("s", "c-next"); // 削除の後の、ほかの保存
  assert.equal(rows("sessions.json").length, 0, "旧い claude の行が sessions.json に戻らない");
  const l = named("s");
  assert.equal(l.length, 1);
  assert.equal(l[0].agentId, "a-3");
});

test("削除（同じ種類 claude → claude）の後の保存: agentId が旧いまま書き戻らない", async () => {
  await seed([A1, A2], "a-1", [{ name: "s", agentId: "a-2", conversationId: "c" }]);
  const b = await boot();
  await b.port.remove("a-2");
  await b.mgr.noteConversation("s", "c-next");
  const l = named("s");
  assert.equal(l.length, 1);
  assert.equal(l[0].agentId, "a-1");
});

test("引き継ぎ（remove・resume・保留の適用）の後に、start・stop が 0 回", async () => {
  await seed([A1, A2], "a-1", [{ name: "run", agentId: "a-2", conversationId: "c" }, { name: "idle", agentId: "a-2" }]);
  const running = new Set(["run"]);
  const b = await boot({ running });
  await b.port.remove("a-2");
  assert.deepEqual(b.calls, { start: [], stop: [] }, "remove の後");
  running.clear();
  await b.handover.resume();
  assert.deepEqual(b.calls, { start: [], stop: [] }, "resume の後");
  await b.mgr.applyDeferred("run");
  assert.deepEqual(b.calls, { start: [], stop: [] }, "保留の適用の後");
});

test("start の入口: 保留が在れば適用してから起動する（旧い定義で起動しない）", async () => {
  await seed([A1, A2], "a-1", [{ name: "run", agentId: "a-2", conversationId: "c-run" }]);
  const running = new Set(["run"]);
  const b = await boot({ running });
  await b.port.remove("a-2");
  assert.equal(named("run")[0].agentId, "a-2", "実行中の間は旧いまま（保留）");
  running.clear();
  await b.mgr.start("run").catch(() => undefined);
  assert.equal(named("run")[0].agentId, "a-1", "start の前に新しい定義へ移っている");
  assert.equal(b.handover.readJournal().entries["a-2"], undefined);
});

test("start の入口: 保留を適用できない時は起動を断り、起動は 0 回", async () => {
  await seed([A1, A2], "a-1", [{ name: "run", agentId: "a-2", conversationId: "c-run" }]);
  const running = new Set(["run"]);
  const b = await boot({ applyFails: true, running });
  await b.port.remove("a-2"); // 実行中なので保留
  running.clear();
  await assert.rejects(b.mgr.start("run"), /保留を適用できないので起動しない/);
  assert.deepEqual(b.calls.start, []);
});

test("再起動をまたぐ: 保留ありの削除 → 新しい manager と handover で resume → 保留が移る → 2 回目の再起動で何も変わらず journal の file が残らない", async () => {
  await seed([A1, A2], "a-1", [{ name: "run", agentId: "a-2", conversationId: "c-run" }]);
  const b0 = await boot({ running: new Set(["run"]) });
  assert.deepEqual((await b0.port.remove("a-2") as any).deferred, ["run"]);
  const b1 = await boot();
  assert.equal(named("run").length, 1);
  assert.equal(named("run")[0].agentId, "a-1", "resume で移る");
  // 会話の id（conversationId）は比べから外す: 会話の session は起動の後に fake の supervisor が自分の id を非同期で返し、noteConversation がそれを書く（引き継ぎの結果ではなく、起動からの経過時間で入る時期が変わる）。agentId・previousSessions など意味の在る項目は比べる
  const stable = () => JSON.stringify([rows("sessions.json"), rows("agent-sessions.json")].map((l) => l.map(({ conversationId: _c, ...r }: any) => r)));
  const snap = stable();
  assert.deepEqual(b1.handover.readJournal().entries, {});
  await boot();
  assert.equal(stable(), snap, "2 回目の再起動で何も変わらない");
  assert.equal(existsSync(join(dir, JOURNAL_FILE)) && Object.keys(JSON.parse(readFileSync(join(dir, JOURNAL_FILE), "utf8")).entries ?? {}).length > 0, false, "journal に項目が残らない");
});

// ---- 資格情報の検査（単独） ----
import { OWN_LOGIN_MARK } from "../src/agent-delete-handover.js";
async function credentialCase(sessionStillUses: boolean) {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [A1] }));
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "sessions.json"), JSON.stringify(sessionStillUses ? [{ ...base, name: "late", agentId: "a-2" }] : []));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  const home = join(dir, "agent-homes", "a-2");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, OWN_LOGIN_MARK), "");
  await writeFile(join(home, "auth.json"), "{}");
  const entry = { op: "remove", agentId: "a-2", state: "agent_removed", startedAt: "2026-12-20T00:00:00.000Z", plan: { removed: { id: "a-2", name: "a-2", kind: "claude", createdAt: "2026-02-01T00:00:00.000Z", home: "own", method: null, homeDir: home }, defaultBefore: "a-1", defaultAfter: "a-1", target: null, moves: [], deferred: [], deferredMoves: {}, dividerFor: [] } };
  await writeFile(join(dir, JOURNAL_FILE), JSON.stringify({ version: 1, entries: { "a-2": entry } }));
  await createAgentDeleteHandover({ dir, isRunning: () => sessionStillUses }).resume();
  return home;
}
test("資格情報の検査: 動いている session が使っていれば置き場を消さない（対照: 使っていなければ消える）", async () => {
  assert.equal(existsSync(await credentialCase(false)), false, "対照: 誰も使わなければ消える");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const kept = await credentialCase(true);
  assert.equal(existsSync(join(kept, "auth.json")), true, "session が使っている間は消さない");
  // 止まった後の続きで、計画に無かったその session も残りの定義へ移り、誰も使わなくなった置き場が消える
  await createAgentDeleteHandover({ dir, isRunning: () => false }).resume();
  assert.equal(named("late")[0].agentId, "a-1");
  assert.equal(existsSync(kept), false);
});

// ---- 前の版が書き直した sessions.json を新しい版で読む（固定の fixture。環境変数に依らない） ----
test("前の版が書いた形（agentId の無い行・agent-sessions.json に codex の行）を、新しい版が 1 行ずつ読み、保存しても行が増減しない", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [A1, A3] }));
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "old-claude", conversationId: "c1" }]));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ ...base, name: "old-codex", agent: "codex", agentId: "a-3" }]));
  const b = await boot();
  // noteConversation は会話の id を agent が決める種類（codex）の行だけを書き換える。claude の行は変えない（公開版 3e58eeed も同じ）。codex が使えるかは環境で変わるので、codex の行の書き換えは期待に入れない
  await b.mgr.noteConversation("old-claude", "c2");
  assert.deepEqual(rows("sessions.json").map((r) => r.name), ["old-claude"]);
  assert.deepEqual(rows("agent-sessions.json").map((r) => r.name), ["old-codex"]);
  assert.equal(rows("sessions.json")[0].conversationId, "c1", "claude の行の会話 id は noteConversation で変わらない");
  assert.equal(rows("agent-sessions.json")[0].agentId, "a-3", "codex の行は別 file のまま");
});

// ---- 前の版（公開版 3e58eeed の SavedSession）が書く形の fixture ----
const PREV_FULL = { conversation: true, sleeping: true, sleepHandoff: { id: "h1", stored: "file", session: "full" }, waking: true, turnCut: true, settings: { instructions: "i", mcpServers: { x: {} } }, conversationId: "cv", unknownField: { keep: 1 } };

test("前の版が書いた codex の行（agent: codex・agentId 無し・agent-sessions.json）: codex の定義が 1 件ならその定義に割り当たり、その削除で既定へ移る", async () => {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId: "a-1", agents: [A1, A3] }));
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "sessions.json"), "[]");
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ ...base, name: "old-cx", agent: "codex", conversationId: "cx-1", agentConfig: { model: "gpt-old" } }]));
  const b = await boot();
  const est = await b.port.estimate("a-3");
  assert.deepEqual(est.moves.map((m: any) => [m.name, m.fromAgentId, m.toAgentId]), [["old-cx", "a-3", "a-1"]]);
  await b.port.remove("a-3");
  const l = named("old-cx");
  assert.equal(l.length, 1);
  assert.equal(rows("agent-sessions.json").length, 0, "claude へ移ったので agent-sessions.json から出る");
  assert.equal(l[0].agentId, "a-1"); assert.equal(l[0].agent, undefined);
  assert.equal(l[0].conversationId, undefined);
  assert.equal(l[0].previousSessions[0].providerSessionId, "cx-1");
});

test("前の版の全部の項目を持つ行（conversation・sleeping・sleepHandoff・waking・turnCut・settings・agentId 無しの claude）: claude の定義が 1 件ならその定義に割り当たり、項目は残る（turnCut と会話の id だけ外れる）", async () => {
  await seed([A1, A3], "a-1", [{ ...PREV_FULL, name: "full" }]);
  const b = await boot();
  await b.port.remove("a-1"); // 唯一の claude の定義 → codex（a-3）へ
  const l = named("full");
  assert.equal(l.length, 1);
  const r = l[0];
  assert.equal(r.agentId, "a-3"); assert.equal(r.agent, "codex");
  assert.equal(rows("sessions.json").length, 0);
  assert.deepEqual([r.conversation, r.sleeping, r.sleepHandoff, r.waking, r.settings, r.unknownField], [true, true, PREV_FULL.sleepHandoff, true, PREV_FULL.settings, { keep: 1 }]);
  assert.equal(r.turnCut, undefined); assert.equal(r.conversationId, undefined);
  assert.equal(r.previousSessions[0].providerSessionId, "cv");
});

test("agentId の無い claude の行: claude の定義が 2 件ある時（起動では決まらない）は、どちらの削除でも移す（残りの定義で旧い会話の id を再開しない。AP11-10）", async () => {
  await seed([A1, A2], "a-1", [{ name: "loose", conversationId: "c0" }]);
  const b = await boot();
  assert.deepEqual((await b.port.estimate("a-2")).moves.map((m) => m.name), ["loose"]);
  assert.deepEqual((await b.port.estimate("a-1")).moves.map((m) => m.name), ["loose"]);
  await b.port.remove("a-2");
  const r = named("loose")[0];
  assert.equal(r.agentId, "a-1"); assert.equal(r.conversationId, undefined);
  assert.equal(r.previousSessions[0].providerSessionId, "c0");
});
