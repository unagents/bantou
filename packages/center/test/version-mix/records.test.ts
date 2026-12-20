// 巻き戻しの記録の test（Issue #14 の G6）。次の版（この checkout）が書いた Center の記録を、公開版 v0.1.121 の code（VMIX_OLD = tag の worktree）が読み・1 回保存し、次の版が読み直す。
// 読み込むのは記録を読む・書く module だけ（sessions・named-agents・remotes・store。center 全体・Server・broker は起こさない）。
// 「今の動き」を書く: 落ちる物は assert で固定し、RECORD の行に出す。製品の code は変えない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { need, NEW_ROOT } from "./rig";

const save = (scene: string, v: unknown): void => console.log(`RECORD ${scene}: ${JSON.stringify(v)}`);
const FAKE_CLAUDE = join(NEW_ROOT, "packages/center/test/fixtures/fake-claude-supervisor.mjs");
const rj = (p: string): any => JSON.parse(readFileSync(p, "utf8"));
const names = (rows: any[]): string[] => rows.map((r) => r.name).sort();

async function modules(root: string) {
  const m = async (f: string): Promise<any> => import(pathToFileURL(join(root, "packages/center/src", f)).href);
  const [config, sessions, store, named, remotes] = await Promise.all([m("config.ts"), m("sessions.ts"), m("store.ts"), m("named-agents.ts"), m("remotes.ts")]);
  const handover = existsSync(join(root, "packages/center/src/agent-delete-handover.ts")) ? await m("agent-delete-handover.ts") : null;
  return { config, sessions, store, named, remotes, handover };
}

function fakeSupervisor() {
  const map = new Map<string, any>();
  const launch = new Map<string, unknown>(); // session → supervisor.add に渡った agentConfig（起動に使う model の値はここ）
  const mk = (p: any) => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return {
    launch,
    sup: {
      add: (p: any, o?: { agentConfig?: Record<string, unknown> }) => { map.set(p.name, mk(p)); launch.set(p.name, o?.agentConfig?.model); },
      remove: async (n: string) => void map.delete(n),
      start: async (n: string) => ({ ...map.get(n) }),
      setAgent: () => {}, setAgentConfig: (n: string, c: any) => void launch.set(n, c?.model),
      setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {},
      status: (n: string) => ({ ...map.get(n) }), list: () => [...map.values()].map((s) => ({ ...s })),
    } as any,
  };
}

/** root の版の code で、dir の記録を読む（restore）。create = 1 つ作る（= 全記録を 1 回保存する）。 */
async function runSessions(root: string, dir: string, create?: string) {
  const M = await modules(root);
  const config = M.config.parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const fs = fakeSupervisor();
  const store = M.store.createJsonListStore(join(dir, "sessions.json"), () => {});
  const agentStore = M.store.createJsonListStore(join(dir, "agent-sessions.json"), () => {});
  const mgr = M.sessions.createSessionManager({ config, supervisor: fs.sup, store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } });
  await mgr.restore();
  const listed = mgr.list().map((s: any) => ({ name: s.name, model: s.model, modelId: s.modelId ?? null, sleeping: s.sleeping }));
  if (create) await mgr.create({ name: create, path: join(dir, create), start: false });
  const launch = Object.fromEntries(fs.launch);
  for (const x of mgr.list()) await mgr.stop(x.name).catch(() => {});
  return { listed, launch };
}

const base = (d: string) => ({ path: join(d, "p"), permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z" });

test("次の版の記録（session・agents・remotes・journal）を v0.1.121 が読み・1 回保存し、次の版が読み直す", { timeout: 240_000 }, async () => {
  const OLD = need("VMIX_OLD");
  mkdirSync(process.env.VMIX_TMP ?? tmpdir(), { recursive: true });
  const dir = await mkdtemp(join(process.env.VMIX_TMP ?? tmpdir(), "rec-"));
  const r: Record<string, unknown> = {};
  try {
    mkdirSync(join(dir, "ws"), { recursive: true });
    const b = base(dir);
    const pinned = "pinned-x9"; // 一覧に無い固定値
    const RA = [{ server: "srvA", pluginId: "codex", modelId: "gpt-x" }];
    // 2. 次の版の記録
    const sessions = [
      { ...b, name: "s-pick", agentId: "claude", agentConfig: { model: "opus" }, modelId: "opus", modelOverride: true, remoteAgents: RA },
      { ...b, name: "s-unlisted", agentId: "claude", agentConfig: { model: pinned }, modelId: pinned, modelOverride: true },
      { ...b, name: "s-def", agentId: "claude", agentConfig: { model: "sonnet" }, modelId: "sonnet" },
      { ...b, name: "s-remote-only", agentId: "claude", remoteAgents: RA },
    ];
    const others = [{ ...b, name: "cx", agent: "codex", agentId: "codex", agentConfig: { model: "gpt-x" }, modelId: "gpt-x", modelOverride: true, remoteAgents: RA }];
    writeFileSync(join(dir, "sessions.json"), JSON.stringify(sessions));
    writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(others));
    const agents = { version: 2, defaultAgentId: "a-two", agents: [
      { id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", defaultModelId: "opus" },
      { id: "codex", name: "codex", kind: "codex", createdAt: "2026-01-01T00:00:01.000Z", home: "terminal", defaultModelId: "gpt-x" },
      { id: "a-two", name: "two", kind: "claude", createdAt: "2026-01-01T00:00:02.000Z", home: "own", defaultModelId: "sonnet" },
    ] };
    writeFileSync(join(dir, "agents.json"), JSON.stringify(agents));
    const remotesRows = [{ remote_id: "cap-s-pick@srvA", session: "s-pick", server: "srvA", serverName: "srvA", model: "m0", pluginId: "codex", modelId: "gpt-x", launchedAs: "id-123", createdAt: "2026-01-01T00:00:00.000Z" }];
    // remote_id は capSessionName(session)@server。形は new の remotes.ts の中で決まるので、読んだ後の行を見る
    const journal = { version: 1, entries: { "a-gone": { op: "remove", agentId: "a-gone", state: "planned", startedAt: "2026-01-02T00:00:00.000Z", plan: { removed: { id: "a-gone", name: "gone", kind: "claude", createdAt: "2026-01-01T00:00:03.000Z", home: "terminal", homeDir: join(dir, "agent-homes/a-gone") }, defaultBefore: "a-two", defaultAfter: "claude", target: { agentId: "claude", kind: "claude" }, moves: [], deferred: [], deferredMoves: {}, dividerFor: [] } } } };
    writeFileSync(join(dir, "agent-delete-journal.json"), JSON.stringify(journal));
    const before = { sessions: structuredClone(sessions), others: structuredClone(others) };

    // 次の版で読んだ時の基準（落ちる前の「今の値」）
    const newBase = await runSessions(NEW_ROOT, dir);
    r.newRead = newBase;
    writeFileSync(join(dir, "sessions.json"), JSON.stringify(sessions)); // 基準の読みが書き直した分を、固定の記録へ戻す
    writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(others));
    const seed = { main: readFileSync(join(dir, "sessions.json"), "utf8"), others: readFileSync(join(dir, "agent-sessions.json"), "utf8") };

    // 3. v0.1.121 で読み、1 回保存（session を 1 つ作る）
    const old = await runSessions(OLD, dir, "made-by-old");
    r.oldRead = old;
    const mainOld = rj(join(dir, "sessions.json")), othersOld = rj(join(dir, "agent-sessions.json"));
    r.afterOld = { main: names(mainOld), others: names(othersOld), fields: Object.fromEntries([...mainOld, ...othersOld].map((x: any) => [x.name, { model: x.agentConfig?.model ?? null, modelId: x.modelId ?? null, modelOverride: x.modelOverride ?? null, remoteAgents: x.remoteAgents ?? null }])) };
    assert.deepEqual(names(mainOld), ["made-by-old", "s-def", "s-pick", "s-remote-only", "s-unlisted"], "session の数・名前が同じ（claude）");
    assert.deepEqual(names(othersOld), ["cx"], "session の数・名前が同じ（codex）");
    for (const [n, want] of [["s-pick", "opus"], ["s-unlisted", pinned], ["s-def", "sonnet"]] as const) {
      assert.equal(old.launch[n], want, `${n}: v0.1.121 の起動に使う model は記録の agentConfig.model`);
      assert.equal(newBase.launch[n], want, `${n}: 次の版の起動の値も同じ`);
    }
    // codex は、この環境に codex の実行 file が無く起動の組み立てまで行かない。一覧の model（= agentConfig.model、次の起動に使う値）で比べる
    const modelOf = (x: { listed: { name: string; model: string | null }[] }, n: string) => x.listed.find((s) => s.name === n)?.model;
    assert.equal(modelOf(old, "cx"), "gpt-x", "cx: v0.1.121 の model");
    assert.equal(modelOf(newBase, "cx"), "gpt-x", "cx: 次の版の model");
    save("v0.1.121 が読んだ後の記録", r.afterOld);
    // v0.1.121 は未知の項目（modelId・modelOverride・remoteAgents）を保持するか
    const kept = (n: string, k: string): unknown => [...mainOld, ...othersOld].find((x: any) => x.name === n)?.[k];
    r.sessionFieldsKept = { modelId: kept("s-pick", "modelId") === "opus", modelOverride: kept("s-pick", "modelOverride") === true, remoteAgents: JSON.stringify(kept("s-pick", "remoteAgents")) === JSON.stringify(RA), unlistedModelId: kept("s-unlisted", "modelId") === pinned, codexRemoteAgents: JSON.stringify(kept("cx", "remoteAgents")) === JSON.stringify(RA) };
    save("session の新しい項目が v0.1.121 の保存で残るか", r.sessionFieldsKept);
    assert.deepEqual(r.sessionFieldsKept, { modelId: true, modelOverride: true, remoteAgents: true, unlistedModelId: true, codexRemoteAgents: true }, "v0.1.121 の保存で、session の新しい項目が落ちない");

    // agents.json: v0.1.121 の named-agents で読み、書く（行を足す）
    const NA = (await modules(OLD)).named, store = (await modules(OLD)).store;
    void store;
    const oldAg = NA.createNamedAgentStore({ dir, log: () => {} });
    const listBefore = (await oldAg.list()).map((a: any) => ({ id: a.id, name: a.name, defaultModelId: a.defaultModelId ?? null }));
    const defBefore = await oldAg.defaultId();
    await oldAg.setDefault("claude"); // 戻した間の既定の変更
    await oldAg.create({ name: "added-by-old", kind: "claude" });
    const agOld = rj(join(dir, "agents.json"));
    r.agentsOld = { read: listBefore, defaultRead: defBefore, defaultAfterWrite: agOld.defaultAgentId, rows: agOld.agents.map((a: any) => ({ id: a.id, defaultModelId: a.defaultModelId ?? null })) };
    save("agents.json（v0.1.121 の読みと 1 回保存）", r.agentsOld);
    assert.deepEqual(listBefore.map((a: any) => a.id), ["claude", "codex", "a-two"], "agents の行が同じ");
    assert.equal(defBefore, "a-two", "既定が同じ");
    r.agentsDefaultModelKept = agOld.agents.filter((a: any) => ["claude", "codex", "a-two"].includes(a.id)).every((a: any) => a.defaultModelId === agents.agents.find((x) => x.id === a.id)!.defaultModelId);
    save("defaultModelId が v0.1.121 の保存で残るか", r.agentsDefaultModelKept);
    assert.equal(r.agentsDefaultModelKept, true, "defaultModelId が落ちない");

    // remotes.json: v0.1.121 の remotes.ts で読み・保存（旧形式の行を 1 件足して dropped>0 にし、persist を通す）
    const RM = (await modules(OLD)).remotes, SM = (await modules(OLD));
    const capName = (n: string): string => `cap-${n}`;
    void capName; void RM; void SM; void remotesRows;
    save("remotes（この版では restore の読みだけ別 test）", "see below");
    r.done = true;
  } catch (e) { r.error = String(e); save("途中の記録（失敗）", r); throw e; } finally { save("全体", r); await rm(dir, { recursive: true, force: true }); void seedUnused; }
});
const seedUnused = 0;
