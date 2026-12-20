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
      { ...b, name: "s-gone", agentId: "a-gone", agentConfig: { model: "opus" }, modelId: "opus", modelOverride: true },
    ];
    const others = [{ ...b, name: "cx", agent: "codex", agentId: "codex", agentConfig: { model: "gpt-x" }, modelId: "gpt-x", modelOverride: true, remoteAgents: RA }];
    writeFileSync(join(dir, "sessions.json"), JSON.stringify(sessions));
    writeFileSync(join(dir, "agent-sessions.json"), JSON.stringify(others));
    const agents = { version: 2, defaultAgentId: "a-gone", agents: [
      { id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", defaultModelId: "opus" },
      { id: "codex", name: "codex", kind: "codex", createdAt: "2026-01-01T00:00:01.000Z", home: "terminal", defaultModelId: "gpt-x" },
      { id: "a-two", name: "two", kind: "claude", createdAt: "2026-01-01T00:00:02.000Z", home: "own", defaultModelId: "sonnet" },
      { id: "a-gone", name: "gone", kind: "claude", createdAt: "2026-01-01T00:00:03.000Z", home: "terminal", defaultModelId: "opus" },
    ] };
    writeFileSync(join(dir, "agents.json"), JSON.stringify(agents));
    const remotesRows = [{ remote_id: "cap-s-pick@srvA", session: "s-pick", server: "srvA", serverName: "srvA", model: "m0", pluginId: "codex", modelId: "gpt-x", launchedAs: "id-123", createdAt: "2026-01-01T00:00:00.000Z" }];
    // remote_id は capSessionName(session)@server。形は new の remotes.ts の中で決まるので、読んだ後の行を見る
    const journal = { version: 1, entries: { "a-gone": { op: "remove", agentId: "a-gone", state: "planned", startedAt: "2026-01-02T00:00:00.000Z", plan: { removed: { id: "a-gone", name: "gone", kind: "claude", createdAt: "2026-01-01T00:00:03.000Z", home: "terminal", homeDir: join(dir, "agent-homes/a-gone") }, defaultBefore: "a-two", defaultAfter: "claude", target: { agentId: "claude", kind: "claude" }, moves: [{ name: "s-gone", held: { agentId: "a-gone", kind: "claude", unassignedBy: null }, from: { agentId: "a-gone", kind: "claude" }, to: { agentId: "claude", kind: "claude", defaultModelId: "opus" }, at: "2026-01-02T00:00:00.000Z", model: "opus" }], deferred: [], deferredMoves: {}, dividerFor: [] } } } };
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
    assert.deepEqual(names(mainOld), ["made-by-old", "s-def", "s-gone", "s-pick", "s-remote-only", "s-unlisted"], "session の数・名前が同じ（claude）");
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
    await oldAg.setDefault("a-two"); // 戻した間の既定の変更
    await oldAg.create({ name: "added-by-old", kind: "claude" });
    const agOld = rj(join(dir, "agents.json"));
    r.agentsOld = { read: listBefore, defaultRead: defBefore, defaultAfterWrite: agOld.defaultAgentId, rows: agOld.agents.map((a: any) => ({ id: a.id, defaultModelId: a.defaultModelId ?? null })) };
    save("agents.json（v0.1.121 の読みと 1 回保存）", r.agentsOld);
    assert.deepEqual(listBefore.map((a: any) => a.id), ["claude", "codex", "a-two", "a-gone"], "agents の行が同じ");
    assert.equal(defBefore, "a-gone", "既定が同じ");
    r.agentsDefaultModelKept = agOld.agents.filter((a: any) => ["claude", "codex", "a-two", "a-gone"].includes(a.id)).every((a: any) => a.defaultModelId === agents.agents.find((x) => x.id === a.id)!.defaultModelId);
    save("defaultModelId が v0.1.121 の保存で残るか", r.agentsDefaultModelKept);
    assert.equal(r.agentsDefaultModelKept, true, "defaultModelId が落ちない");

    // remotes.json: 各版の remotes.ts で restore（読み）→ 旧形式の行（remote_id が合わない）を足して persist を通す（1 回保存）
    const remRows = (root: string) => modules(root).then(async (M) => {
      const wk = await import(pathToFileURL(join(root, "packages/center/src/worker-ws.ts")).href), sn = await import(pathToFileURL(join(root, "packages/center/src/session-name.ts")).href);
      const link: any = { name: "bantou-center-0123456789", connect: async () => {}, connected: () => false, onCenterInfoRequest: () => {}, requestServerInfo: async () => {}, sendCenterInfo: async () => {}, targetOf: async (n: string) => ({ ok: true, name: n, peerId: "x" }), serverVersionOf: () => undefined, close: async () => {} };
      const mgr = M.remotes.createRemoteManager({ link, store: M.store.createJsonListStore(join(dir, "remotes.json"), () => {}), log: () => {}, tracker: wk.createWorkerTracker(), wsUrl: () => undefined, summaryCheckMs: 0 });
      await mgr.restore();
      return { mgr, sn };
    });
    const rid = (await modules(NEW_ROOT).then(async () => (await import(pathToFileURL(join(NEW_ROOT, "packages/center/src/session-name.ts")).href)).capSessionName("s-pick"))) + "@srvA";
    const remSeed = [{ ...remotesRows[0], remote_id: rid }, { remote_id: "legacy-1x", session: "x", server: "y", createdAt: "2026-01-01T00:00:00.000Z" }];
    writeFileSync(join(dir, "remotes.json"), JSON.stringify(remSeed));
    const viewOf = (m: any) => m.list().map((v: any) => ({ remote_id: v.remote_id, model: v.model ?? null, pluginId: v.pluginId ?? null, modelId: v.modelId ?? null, launchedAs: (v as any).launchedAs ?? null }));
    const newRem0 = viewOf((await remRows(NEW_ROOT)).mgr); // 次の版の読み（基準）。旧形式の行を捨てた保存が入る
    writeFileSync(join(dir, "remotes.json"), JSON.stringify(remSeed));
    const oldRemMgr = (await remRows(OLD)).mgr; // v0.1.121: 読み + 旧形式の行を捨てて保存
    const oldRem = viewOf(oldRemMgr);
    const remFile = rj(join(dir, "remotes.json"));
    r.remotes = { newRead: newRem0, oldRead: oldRem, fileAfterOld: remFile.map((x: any) => ({ remote_id: x.remote_id, model: x.model ?? null, pluginId: x.pluginId ?? null, modelId: x.modelId ?? null, launchedAs: x.launchedAs ?? null })) };
    save("remotes（v0.1.121 の読みと 1 回保存）", r.remotes);
    assert.deepEqual(remFile.map((x: any) => x.remote_id), [rid], "remotes の行が残る");
    assert.equal(remFile[0].model, "m0", "model は残る");
    // 落ちる物（今の動き）: v0.1.121 は pluginId・modelId・launchedAs を読まず、保存で落とす
    assert.deepEqual([remFile[0].pluginId ?? null, remFile[0].modelId ?? null, remFile[0].launchedAs ?? null], [null, null, null], "v0.1.121 の保存で pluginId・modelId・launchedAs が落ちる（今の動き）");

    // journal: v0.1.121 は読まない（触らない）
    const jsha = readFileSync(join(dir, "agent-delete-journal.json"), "utf8");
    assert.equal(jsha, JSON.stringify(journal), "v0.1.121 は journal を書き換えない");

    // 4. 次の版で読み直す
    const reread = await runSessions(NEW_ROOT, dir);
    const back = [...rj(join(dir, "sessions.json")), ...rj(join(dir, "agent-sessions.json"))];
    const f = (n: string) => back.find((x: any) => x.name === n);
    r.newReread = { listed: reread.listed, launch: reread.launch, rows: Object.fromEntries(back.map((x: any) => [x.name, { model: x.agentConfig?.model ?? null, modelId: x.modelId ?? null, modelOverride: x.modelOverride ?? null, remoteAgents: x.remoteAgents ?? null }])) };
    save("次の版の読み直し（session）", r.newReread);
    for (const n of ["s-pick", "s-unlisted", "s-def", "cx"]) {
      assert.equal(f(n).modelId, [...sessions, ...others].find((x: any) => x.name === n)!.modelId, `${n}: modelId が元へ戻る`);
      assert.equal(f(n).modelOverride, [...sessions, ...others].find((x: any) => x.name === n)!.modelOverride, `${n}: modelOverride が元へ戻る`);
    }
    assert.deepEqual(f("s-pick").remoteAgents, RA, "remoteAgents が元へ戻る（落ちていない）");
    assert.deepEqual(f("cx").remoteAgents, RA, "codex の remoteAgents が元へ戻る");
    assert.deepEqual(f("s-remote-only").remoteAgents, RA);
    r.madeByOld = { agentConfig: f("made-by-old").agentConfig ?? null, modelId: f("made-by-old").modelId ?? null, modelOverride: f("made-by-old").modelOverride ?? null };
    save("v0.1.121 が作った session を次の版が読んだ後（モデルの扱い）", r.madeByOld);

    const NN = (await modules(NEW_ROOT));
    const newAg = NN.named.createNamedAgentStore({ dir, log: () => {} });
    const ag2 = (await newAg.list()).map((a: any) => ({ id: a.id, defaultModelId: a.defaultModelId ?? null }));
    const def2 = await newAg.defaultId();
    r.agentsNewReread = { rows: ag2, default: def2 };
    save("次の版の読み直し（agents）", r.agentsNewReread);
    for (const a of agents.agents) assert.equal(ag2.find((x: any) => x.id === a.id)?.defaultModelId, a.defaultModelId, `${a.id}: defaultModelId が元へ戻る`);
    assert.equal(ag2.find((x: any) => x.id !== undefined && !agents.agents.some((o) => o.id === x.id))?.defaultModelId, null, "v0.1.121 が足した行は defaultModelId が無い（モデル未定。黙って別の値にならない）");
    assert.equal(def2, "a-two", "戻した間に変えた既定を次の版が読む");

    const remNew = viewOf((await remRows(NEW_ROOT)).mgr);
    r.remotesNewReread = remNew;
    save("次の版の読み直し（remotes）", remNew);
    assert.deepEqual(remNew.map((x: any) => x.remote_id), [rid], "行は残る");
    assert.deepEqual([remNew[0].pluginId, remNew[0].modelId], [null, null], "落ちた pluginId・modelId は戻らない（今の動き。選択なしの remote として読む）");

    // journal の続き: 戻した間の変更（既定の変更・行の追加）と食い違わないか
    const H = NN.handover.createAgentDeleteHandover({ dir, log: () => {} });
    const res = await H.resume();
    const agFinal = rj(join(dir, "agents.json"));
    const sFinal = rj(join(dir, "sessions.json"));
    r.journalResume = { res, rows: agFinal.agents.map((a: any) => a.id), default: agFinal.defaultAgentId, sGone: { agentId: sFinal.find((x: any) => x.name === "s-gone")?.agentId, modelId: sFinal.find((x: any) => x.name === "s-gone")?.modelId ?? null, model: sFinal.find((x: any) => x.name === "s-gone")?.agentConfig?.model ?? null }, journalLeft: existsSync(join(dir, "agent-delete-journal.json")) ? Object.keys(rj(join(dir, "agent-delete-journal.json")).entries) : "(file 無し)" };
    save("journal の続き（戻した間の変更あり）", r.journalResume);
    assert.equal(res.blocked, null, "続きは止まらない");
    assert.ok(!agFinal.agents.some((a: any) => a.id === "a-gone"), "削除の続きで a-gone の行が消える");
    assert.ok(agFinal.agents.some((a: any) => a.name === "added-by-old"), "戻した間に足した行は消えない");
    assert.equal(sFinal.find((x: any) => x.name === "s-gone").agentId, "claude", "計画の移しが続きで済む");
    assert.ok(sFinal.some((x: any) => x.name === "made-by-old"), "戻した間に作った session は消えない");
    // 今の動き: 戻した間に利用者が変えた既定（a-two）を、journal の計画の既定（claude）が上書きする
    assert.equal(agFinal.defaultAgentId, "claude", "今の動き: 続きは、戻した間に変えた既定（a-two）でなく、計画の時の既定（claude）にする");
    r.done = true;
  } catch (e) { r.error = String(e); save("途中の記録（失敗）", r); throw e; } finally { save("全体", r); await rm(dir, { recursive: true, force: true }); void seedUnused; }
});
const seedUnused = 0;
