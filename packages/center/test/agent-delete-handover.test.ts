import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { clearUnassigned, collapseSessionRows, createAgentDeleteHandover, HandoverBlockedError, JOURNAL_FILE, migrateRow, type SessionRow } from "../src/agent-delete-handover.js";

let dir: string;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "handover-"));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const AT = new Date("2026-12-20T00:00:00.000Z");
const mk = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A_CLAUDE = mk("a-cl0", "claude", "2026-01-01T00:00:00.000Z", { defaultModelId: "opus" });
const A_WORK = mk("a-wrk", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });
const A_CODEX = mk("a-cdx", "codex", "2026-03-01T00:00:00.000Z", { defaultModelId: "gpt-x" });
const sess = (name: string, agentId: string | undefined, kind: string, extra: object = {}): SessionRow => ({
  name, path: `/work/${name}`, permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", settings: { instructions: `i-${name}`, mcpServers: { x: {} } }, unknownField: { keep: name },
  ...(agentId ? { agentId } : {}), ...(kind === "claude" ? {} : { agent: kind }), conversationId: `conv-${name}`, agentConfig: { model: "custom-model", other: 1 }, turnCut: true, ...extra,
});

interface Fx { agents?: object[]; defaultAgentId?: string | null; main?: SessionRow[]; others?: SessionRow[]; homes?: string[] }
async function setup(fx: Fx): Promise<void> {
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: fx.agents ?? [A_CLAUDE, A_WORK, A_CODEX], ...(fx.defaultAgentId !== undefined ? { defaultAgentId: fx.defaultAgentId } : { defaultAgentId: "a-cl0" }) }, null, 2));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(fx.main ?? []));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify(fx.others ?? []));
  for (const h of fx.homes ?? ["a-cl0", "a-wrk", "a-cdx"]) {
    await mkdir(join(dir, "agent-homes", h), { recursive: true });
    await writeFile(join(dir, "agent-homes", h, ".bantou-own-login"), "");
    await writeFile(join(dir, "agent-homes", h, "cred.json"), "SECRET");
  }
}
const j = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as any;
const rows = (f: string): any[] => j(f);
const make = (o: Partial<Parameters<typeof createAgentDeleteHandover>[0]> = {}) => createAgentDeleteHandover({ dir, now: () => AT, ...o });
const names = (): string[] => [...rows("sessions.json"), ...rows("agent-sessions.json")].map((r) => r.name).sort();

test("claude(既定) を削除 → codex へ（種類が変わる）: file を跨いで移り、旧い会話は履歴へ、モデルは移し先の既定", async () => {
  await setup({ agents: [A_CLAUDE, A_CODEX], main: [sess("s1", "a-cl0", "claude"), sess("s2", undefined, "claude", { sleeping: true })] });
  const h = make();
  const r = await h.remove("a-cl0");
  assert.equal(r.estimate.newDefaultId, "a-cdx");
  assert.deepEqual(rows("sessions.json"), []);
  const o = rows("agent-sessions.json");
  assert.deepEqual(o.map((x) => x.name), ["s1", "s2"]);
  const s1 = o[0];
  assert.equal(s1.agentId, "a-cdx"); assert.equal(s1.agent, "codex");
  assert.equal(s1.conversationId, undefined);
  assert.deepEqual(s1.previousSessions, [{ agentId: "a-cl0", kind: "claude", providerSessionId: "conv-s1", at: AT.toISOString() }]);
  assert.equal(s1.agentConfig.model, "gpt-x"); assert.equal(s1.agentConfig.other, 1);
  assert.equal(s1.turnCut, undefined);
  assert.deepEqual([s1.path, s1.permissionMode, s1.settings, s1.unknownField, s1.createdAt], ["/work/s1", "acceptEdits", { instructions: "i-s1", mcpServers: { x: {} } }, { keep: "s1" }, "2026-01-02T00:00:00.000Z"]);
  assert.equal(o[1].sleeping, true);
  assert.equal(j("agents.json").defaultAgentId, "a-cdx");
  assert.deepEqual(j("agents.json").agents.map((a: any) => a.id), ["a-cdx"]);
  assert.equal(existsSync(join(dir, JOURNAL_FILE)), false);
  assert.equal(existsSync(join(dir, "agent-homes", "a-cl0")), false, "誰も使わない own の置き場は消える");
  assert.equal(existsSync(join(dir, "agent-homes", "a-cdx")), true);
});

test("codex(既定) を削除 → claude へ（逆向き）", async () => {
  await setup({ agents: [A_CLAUDE, A_CODEX], defaultAgentId: "a-cdx", others: [sess("c1", "a-cdx", "codex")] });
  await make().remove("a-cdx");
  assert.deepEqual(rows("agent-sessions.json"), []);
  const r = rows("sessions.json")[0];
  assert.equal(r.agentId, "a-cl0"); assert.equal(r.agent, undefined); assert.equal(r.agentConfig.model, "opus");
  assert.equal(r.previousSessions[0].kind, "codex");
});

test("同じ種類の別アカウント: 旧い id は履歴へ、再開の項目に残さない", async () => {
  await setup({ main: [sess("w1", "a-wrk", "claude")] });
  await make().remove("a-wrk");
  const r = rows("sessions.json")[0];
  assert.equal(r.agentId, "a-cl0"); assert.equal(r.conversationId, undefined);
  assert.equal(r.previousSessions[0].agentId, "a-wrk");
  assert.equal(j("agents.json").defaultAgentId, "a-cl0", "既定でない物の削除は既定を変えない");
});

test("既定の付け替え: 残りの最も古い（createdAt → id）", async () => {
  await setup({ agents: [mk("a-bbb", "claude", "2026-05-01T00:00:00.000Z"), mk("a-aaa", "claude", "2026-05-01T00:00:00.000Z"), mk("a-zzz", "claude", "2026-04-01T00:00:00.000Z"), A_CLAUDE], defaultAgentId: "a-cl0" });
  await make().remove("a-cl0");
  assert.equal(j("agents.json").defaultAgentId, "a-zzz");
});

test("実行中の session は保留: 記録・資格情報は旧いまま。turn の後 applyDeferred で移る。journal が旧い定義の情報を持つ", async () => {
  await setup({ agents: [A_CLAUDE, A_WORK], main: [sess("run", "a-wrk", "claude"), sess("idle", "a-wrk", "claude")] });
  const running = new Set(["run"]);
  const h = make({ isRunning: (n) => running.has(n) });
  const est = await h.estimate("a-wrk");
  assert.equal(est.deferredCount, 1); assert.equal(est.movingCount, 1);
  const r = await h.remove("a-wrk", est);
  assert.deepEqual(r.deferred, ["run"]); assert.equal(r.credentials, "deferred");
  const run = rows("sessions.json").find((x) => x.name === "run");
  assert.equal(run.agentId, "a-wrk"); assert.equal(run.conversationId, "conv-run");
  assert.equal(existsSync(join(dir, "agent-homes", "a-wrk", "cred.json")), true);
  const e = j(JOURNAL_FILE).entries["a-wrk"];
  assert.equal(e.state, "agent_removed"); assert.deepEqual(e.plan.deferred, ["run"]);
  assert.equal(e.plan.removed.homeDir, join(dir, "agent-homes", "a-wrk")); assert.equal(JSON.stringify(e).includes("SECRET"), false);
  assert.deepEqual((await h.applyDeferred("run")), { applied: false, reason: "まだ動いている" });
  running.clear();
  assert.deepEqual(await h.applyDeferred("run"), { applied: true });
  assert.equal(rows("sessions.json").find((x) => x.name === "run").agentId, "a-cl0");
  assert.equal(existsSync(join(dir, JOURNAL_FILE)), false);
  assert.equal(existsSync(join(dir, "agent-homes", "a-wrk")), false);
});

test("見積りと実行の間に状態が変わったら、実行の時の状態で行い、違いを返す", async () => {
  await setup({ main: [sess("a", "a-wrk", "claude")] });
  const h = make();
  const est = await h.estimate("a-wrk");
  const m = rows("sessions.json"); m.push(sess("b", "a-wrk", "claude")); await writeFile(join(dir, "sessions.json"), JSON.stringify(m));
  const r = await h.remove("a-wrk", est);
  assert.equal(r.estimate.movingCount, 2); assert.equal(r.differences.length, 1);
  assert.match(r.differences[0]!, /対象の session が変わった/);
});

test("最後の 1 件: 未割当（agentId を残し unassignedBy）→ 最初の追加で unassignedBy の在る物だけ移る", async () => {
  await setup({ agents: [A_CLAUDE], main: [sess("u1", "a-cl0", "claude"), sess("u2", "a-cl0", "claude", { sleeping: true })] });
  const h = make();
  const est = await h.estimate("a-cl0"); assert.equal(est.willBeUnassigned, true);
  await h.remove("a-cl0");
  const r = rows("sessions.json");
  assert.equal(r[0].agentId, "a-cl0"); assert.deepEqual(r[0].unassignedBy, { agentId: "a-cl0", at: AT.toISOString(), wasSleeping: false });
  assert.equal(r[0].conversationId, undefined, "未割当でも旧い id は再開の項目に残さない");
  assert.equal(r[0].previousSessions[0].providerSessionId, "conv-u1");
  assert.equal(j("agents.json").defaultAgentId, null);
  // 利用者が元から未割当にした物（unassignedBy 無し・agentId 無し）は触らない
  const plain = sess("plain", undefined, "claude"); delete (plain as any).agentId;
  await writeFile(join(dir, "sessions.json"), JSON.stringify([...r, plain]));
  const ag = j("agents.json"); ag.agents.push(A_CODEX); ag.defaultAgentId = "a-cdx"; await writeFile(join(dir, "agents.json"), JSON.stringify(ag));
  assert.deepEqual((await h.assignUnassigned("a-cdx")).moved.sort(), ["u1", "u2"]);
  const o = rows("agent-sessions.json");
  assert.deepEqual(o.map((x) => x.name).sort(), ["u1", "u2"]);
  assert.equal(o[0].unassignedBy, undefined); assert.equal(o[0].agent, "codex"); assert.equal(o[0].previousSessions.length, 1); assert.equal(o[0].previousSessions[0].providerSessionId, `conv-${o[0].name}`);
  assert.equal(rows("sessions.json").map((x) => x.name).join(), "plain");
  assert.equal(existsSync(join(dir, JOURNAL_FILE)), false);
});

test("定義が 2 件以上ある時の追加では assign しない / 利用者の切り替えは unassignedBy を消す", async () => {
  await setup({ main: [sess("u", "a-cl0", "claude", { unassignedBy: { agentId: "x", at: "t" } })] });
  assert.deepEqual(await make().assignUnassigned("a-cdx"), { moved: [] });
  assert.equal(clearUnassigned(rows("sessions.json")[0]!).unassignedBy, undefined);
});

test("migrateRow は何度かけても同じ（previousSessions が増えない）", () => {
  const b = sess("x", "a-wrk", "claude");
  const t = { agentId: "a-cl0", kind: "claude", defaultModelId: "opus" };
  const a1 = migrateRow(b, { agentId: "a-wrk", kind: "claude" }, t, "T");
  assert.deepEqual(migrateRow(b, { agentId: "a-wrk", kind: "claude" }, t, "T"), a1);
  assert.equal((a1.previousSessions as unknown[]).length, 1);
});

test("同時の削除・追加・見積りは 1 つずつ（記録の重なり・消失が無い）", async () => {
  await setup({ main: [sess("a", "a-wrk", "claude"), sess("b", "a-cl0", "claude")], others: [sess("c", "a-cdx", "codex")] });
  const h = make();
  const rs = await Promise.allSettled([h.remove("a-wrk"), h.remove("a-cdx"), h.estimate("a-cl0"), h.remove("a-wrk"), h.assignUnassigned("a-cl0")]);
  assert.equal(rs.filter((x) => x.status === "fulfilled").length >= 3, true);
  assert.equal((rs[3] as PromiseFulfilledResult<{ already?: true }>).value?.already, true, "同じ定義の 2 回目は『済んでいる』");
  assert.deepEqual(names(), ["a", "b", "c"]);
  assert.equal(rows("agent-sessions.json").length, 0);
  assert.deepEqual(j("agents.json").agents.map((a: any) => a.id), ["a-cl0"]);
});

// ---- 落とす試験 ----
async function snapshot(): Promise<string> {
  const out: Record<string, string> = {};
  for (const f of ["agents.json", "sessions.json", "agent-sessions.json", JOURNAL_FILE, "agents-removed.json"]) out[f] = existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "";
  out.homes = readdirSync(join(dir, "agent-homes")).sort().join();
  return JSON.stringify(out);
}
const scenarios: { name: string; fx: () => Fx; act: (h: ReturnType<typeof make>) => Promise<unknown>; running?: string[] }[] = [
  { name: "cross-kind+same-kind+sleeping", fx: () => ({ main: [sess("s1", "a-cl0", "claude"), sess("s2", "a-cl0", "claude", { sleeping: true })], others: [sess("c1", "a-cdx", "codex")] }), act: (h) => h.remove("a-cl0") },
  { name: "claude id（agents-removed）", fx: () => ({ agents: [mk("claude", "claude", "2026-01-01T00:00:00.000Z"), A_CODEX], defaultAgentId: "claude", homes: ["claude", "a-cdx"], main: [sess("s1", "claude", "claude")] }), act: (h) => h.remove("claude") },
  { name: "deferred", fx: () => ({ main: [sess("run", "a-cl0", "claude"), sess("idle", "a-cl0", "claude")] }), act: async (h) => { await h.remove("a-cl0"); } , running: ["run"] },
  { name: "last one", fx: () => ({ agents: [A_CLAUDE], main: [sess("s1", "a-cl0", "claude")] }), act: (h) => h.remove("a-cl0") },
  { name: "assign", fx: () => ({ agents: [A_CODEX], defaultAgentId: "a-cdx", main: [sess("u", "a-cl0", "claude", { unassignedBy: { agentId: "a-cl0", at: "t" } })] }), act: (h) => h.assignUnassigned("a-cdx") },
];
for (const sc of scenarios) {
  test(`落とす: ${sc.name} — 全部の書き込みの前後で落ちても、続きで移した後の形に揃う（重なり・消失なし）`, async () => {
    const mkH = (fault?: (p: string) => void) => make({ isRunning: (n) => (sc.running ?? []).includes(n), ...(fault ? { fault } : {}) });
    await setup(sc.fx());
    const points: string[] = [];
    await sc.act(mkH((p) => { points.push(p); }));
    const expected = await snapshot();
    const before = names();
    assert.ok(points.length >= 4, `点が少ない: ${points.join()}`);
    for (let i = 0; i < points.length; i++) {
      await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
      await setup(sc.fx());
      let n = 0;
      await assert.rejects(sc.act(mkH((p) => { if (n++ === i) throw new Error(`CRASH@${p}`); })), /CRASH@/);
      // 落ちた直後の状態でも、journal を通した読みで重なり・消失が無い
      const jr = existsSync(join(dir, JOURNAL_FILE)) ? JSON.parse(readFileSync(join(dir, JOURNAL_FILE), "utf8")) : null;
      const c = collapseSessionRows(rows("sessions.json"), rows("agent-sessions.json"), jr);
      assert.equal(new Set([...c.main, ...c.others].map((r) => r.name)).size, [...c.main, ...c.others].length, `重なり: 点 ${i} ${points[i]}`);
      assert.equal([...c.main, ...c.others].length, before.length, `消失: 点 ${i} ${points[i]}`);
      const started = jr !== null;
      const initialSnap = started ? "" : await snapshot();
      const r = await mkH().resume();
      assert.equal(r.blocked, null);
      if (!started && (await snapshot()) === initialSnap && initialSnap !== expected) {
        // journal を書く前に落ちた = 何も始まっていない（元のまま）。やり直せば同じ結果になる
        await sc.act(mkH());
      }
      assert.equal(await snapshot(), expected, `点 ${i} (${points[i]}) の後の続きが、落ちなかった時と同じにならない`);
    }
  });
}

test("journal が壊れている・知らない版・不正な項目: 進めず、理由を log に残し、消さない", async () => {
  for (const body of ["{not json", JSON.stringify({ version: 99, entries: {} }), JSON.stringify({ version: 1, entries: { x: { op: "remove", agentId: "x", state: "weird", plan: {} } } })]) {
    await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
    await setup({ main: [sess("a", "a-wrk", "claude")] });
    await writeFile(join(dir, JOURNAL_FILE), body);
    const logs: string[] = [];
    const h = make({ log: (m) => logs.push(m) });
    const r = await h.resume();
    assert.ok(r.blocked, body);
    await assert.rejects(h.remove("a-wrk"), HandoverBlockedError);
    await assert.rejects(h.estimate("a-wrk"), HandoverBlockedError);
    assert.equal(readFileSync(join(dir, JOURNAL_FILE), "utf8"), body);
    assert.equal(rows("sessions.json")[0].agentId, "a-wrk");
    assert.ok(logs.some((l) => l.includes("journal")), logs.join());
  }
});

test("資格情報: 共用・外部の path・symlink・印無し・terminal・使っている session が 1 つでもあれば消さない", async () => {
  const cases: { name: string; prep: () => Promise<void>; extra?: Fx }[] = [
    { name: "印無し", prep: async () => { await rm(join(dir, "agent-homes", "a-wrk", ".bantou-own-login")); } },
    { name: "symlink（外部の path）", prep: async () => { await mkdir(join(dir, "ext")); await writeFile(join(dir, "ext", "cred"), "S"); await rm(join(dir, "agent-homes", "a-wrk"), { recursive: true }); symlinkSync(join(dir, "ext"), join(dir, "agent-homes", "a-wrk")); } },
    { name: "ほかの定義と共用", prep: async () => { symlinkSync(join(dir, "agent-homes", "a-wrk"), join(dir, "agent-homes", "a-cdx2")); const a = j("agents.json"); a.agents.push(mk("a-cdx2", "claude", "2026-09-01T00:00:00.000Z")); await writeFile(join(dir, "agents.json"), JSON.stringify(a)); } },
    { name: "terminal の行", prep: async () => { const a = j("agents.json"); a.agents.find((x: any) => x.id === "a-wrk").home = "terminal"; await writeFile(join(dir, "agents.json"), JSON.stringify(a)); } },
    { name: "端末側の置き場と重なる", prep: async () => undefined },
  ];
  for (const c of cases) {
    await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true });
    await setup({ main: [sess("a", "a-wrk", "claude")] });
    await c.prep();
    const logs: string[] = [];
    const r = await make({ log: (m) => logs.push(m), ...(c.name === "端末側の置き場と重なる" ? { terminalHomes: [join(dir, "agent-homes", "a-wrk")] } : {}) }).remove("a-wrk");
    assert.equal((r.credentials as any).released, false, c.name);
    assert.equal(existsSync(join(dir, "agent-homes", "a-wrk")), true, c.name);
    if (c.name.startsWith("symlink")) assert.equal(readFileSync(join(dir, "ext", "cred"), "utf8"), "S");
    assert.ok(logs.some((l) => l.includes("資格情報を消さずに残す")), c.name);
  }
});

test("資格情報: 動いている process が在れば消さない（保留中）/ 外す前の logout は token の時は流さない", async () => {
  await setup({ main: [sess("run", "a-wrk", "claude")] });
  const called: string[] = [];
  const h = make({ isRunning: () => true, beforeRemoveHome: async (d) => { called.push(d.id); } });
  const r = await h.remove("a-wrk");
  assert.equal(r.credentials, "deferred"); assert.deepEqual(called, []);
  assert.equal(existsSync(join(dir, "agent-homes", "a-wrk", "cred.json")), true);
});

test("定義が無い削除は断る", async () => {
  await setup({});
  await assert.rejects(make().remove("a-nope"), /無い/);
  assert.equal(readdirSync(dir).includes(JOURNAL_FILE), false);
});
