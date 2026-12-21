// #11 AP11-3 項目 5: 公開版（3e58eeed の checkout を PUBLIC_CENTER_SRC が指す時だけ）が移した後・保留・未割当の data を読み書きした後に、新しい版へ戻しても壊れない。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager as createNew, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

const PUB = process.env.PUBLIC_CENTER_SRC;
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
function fakeSupervisor(started: string[]) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => { started.push(n); return { ...map.get(n)! }; }, stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

test("公開版が移した後・保留・未割当の data を読み書きしても、新しい版で未割当・眠り・履歴・モデルが壊れない", { skip: PUB === undefined }, async () => {
  const pubMod = (await import(pathToFileURL(join(PUB!, "sessions.ts")).href)) as { createSessionManager: typeof createNew };
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "pub-"));
  try {
    const b = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", unknownField: { keep: 1 } };
    const prev = (kind: string, id: string) => [{ agentId: "a-old", kind, providerSessionId: id, at: "t" }];
    const main = [
      { ...b, name: "moved", agentId: "claude", agentConfig: { model: "opus" }, modelId: "opus", previousSessions: prev("codex", "OLD-CONV") },
      { ...b, name: "unassigned", agentId: "a-gone", sleeping: true, unassignedBy: { agentId: "a-gone", at: "t", wasSleeping: false } },
      { ...b, name: "sleeper", agentId: "claude", sleeping: true, agentConfig: { model: "opus" }, previousSessions: prev("claude", "OLD-2") },
      { ...b, name: "deferred", agentId: "a-old", conversationId: "KEEP-DEFERRED" },
    ];
    const others = [{ ...b, name: "cx", agent: "codex", agentId: "a-cdx", agentConfig: { model: "gpt-5.4" }, previousSessions: prev("claude", "OLD-3") }];
    const wr = async () => { await writeFile(join(dir, "sessions.json"), JSON.stringify(main)); await writeFile(join(dir, "agent-sessions.json"), JSON.stringify(others)); };
    await wr();
    const mkMgr = async (f: typeof createNew, started: string[]) => {
      const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
      const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
      const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
      const m = f({ config, supervisor: fakeSupervisor(started), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as never);
      await m.restore();
      return m;
    };
    const rd = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
    const startedPub: string[] = [];
    const pm = await mkMgr(pubMod.createSessionManager, startedPub);
    // (a) 未割当・眠りは起動しない
    assert.equal(startedPub.includes("unassigned"), false, "(a) 未割当は起動しない");
    assert.equal(startedPub.includes("sleeper"), false);
    // 公開版が書き戻し、モデルを変える
    await pm.create({ name: "zz", path: join(dir, "zz"), start: false }).catch(() => {});
    await pm.setModel("moved", "sonnet").catch(() => {});
    const m1 = rd("sessions.json");
    const moved1 = m1.find((r) => r.name === "moved");
    // (c) 公開版の code が実際に model を変えさせた（setSessionModel 相当）: 書かれた値が変わっている
    assert.notEqual(moved1.agentConfig?.model ?? moved1.modelId, "opus", "(c) 公開版が model を変えた");
    // (b) 旧い会話の id を別の認証・別の種類で再開しない
    assert.notEqual(moved1.conversationId, "OLD-CONV", "(b)");
    assert.notEqual(m1.find((r) => r.name === "unassigned")?.conversationId, "OLD-CONV");
    // (c) 移した後のモデルで動く（公開版が書いた agentConfig.model を新しい版が読む）
    const newStarted: string[] = [];
    const nm = await mkMgr(createNew, newStarted);
    const after = [...rd("sessions.json"), ...rd("agent-sessions.json")];
    const get = (n: string) => after.find((r) => r.name === n);
    // (d) 戻した後も壊れない
    assert.deepEqual(get("unassigned")?.unassignedBy, { agentId: "a-gone", at: "t", wasSleeping: false });
    assert.equal(get("unassigned")?.sleeping, true);
    assert.equal(get("sleeper")?.sleeping, true);
    assert.deepEqual(get("sleeper")?.previousSessions, prev("claude", "OLD-2"));
    assert.deepEqual(get("moved")?.previousSessions, prev("codex", "OLD-CONV"));
    assert.deepEqual(get("moved")?.unknownField, { keep: 1 });
    assert.equal(get("deferred")?.conversationId, "KEEP-DEFERRED");
    assert.equal(get("moved")?.agentConfig?.model, moved1.agentConfig?.model, "(c) agentConfig.model が正（公開版が変えた値のまま）");
    // (c) 新しい版は agentConfig.model の値を正として読み直す。modelId と食い違っても agentConfig.model に従う
    assert.equal(nm.list().find((x) => x.name === "moved")?.model ?? get("moved")?.agentConfig?.model, get("moved")?.agentConfig?.model, "(c) 一覧の model が agentConfig.model");
    // (c) 一覧に無い値は古い値として保ち、別のモデルに替えない（書き戻しをまたいでも）
    const cur = rd("sessions.json");
    cur.find((r) => r.name === "moved").agentConfig = { model: "zz-not-in-catalog" };
    await writeFile(join(dir, "sessions.json"), JSON.stringify(cur));
    const nm2 = await mkMgr(createNew, []);
    await nm2.create({ name: "zz2", path: join(dir, "zz2"), start: false }).catch(() => {});
    assert.equal([...rd("sessions.json"), ...rd("agent-sessions.json")].find((r) => r.name === "moved")?.agentConfig?.model, "zz-not-in-catalog", "(c) 一覧に無い値を別のモデルに替えない");
    for (const x of nm2.list()) await nm2.stop(x.name).catch(() => {});
    assert.equal(nm.unassignedReason("unassigned") !== null, true, "(a) 新しい版でも未割当は断る");
    assert.equal(newStarted.includes("unassigned"), false);
    assert.equal(get("cx")?.agent, "codex");
    for (const m of [pm, nm]) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  } finally { await rm(dir, { recursive: true, force: true }); }
});
