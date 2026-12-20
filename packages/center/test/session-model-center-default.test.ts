// #11 AP13-18(1): 公開版の形の state を、この版の起動と同じ順（daemon.ts:239 migrateAgentsV2 → :241 fillDefaultModels → :248 createNamedAgentStore → :343 createSessionManager → restore → start）で通す。
// daemon.ts は組み立てを 1 つの関数にまとめていて部分だけ呼べないので、順を書き写す（根拠は上の行番号）。
// #11 AP13-17(2): center 共通の remoteControl.model が在る時、model の無い claude の記録は今まで起動していた値で固定する（D112）。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { modelFor, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import { migrateAgentsV2, fillDefaultModels } from "../src/agents-migrate.js";
import { createNamedAgentStore } from "../src/named-agents.js";
import { catalogFor, selectionSourceOf } from "../src/agent-catalogs.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/registry.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const agentConfig = new Map<string, Record<string, unknown> | undefined>();
  const sup = {
    add: (p: ProjectConfig, o?: { agentConfig?: Record<string, unknown> }) => {
      calls.push(`add:${p.name}`);
      agentConfig.set(p.name, o?.agentConfig);
      map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus);
    },
    remove: async (n: string) => {
      calls.push(`remove:${n}`);
      map.delete(n);
    },
    start: async (n: string) => {
      calls.push(`start:${n}`);
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    stop: async (n: string) => {
      calls.push(`stop:${n}`);
      const s = map.get(n)!;
      s.state = "stopped";
      return { ...s };
    },
    setAgentConfig: (n: string, c: Record<string, unknown> | undefined) => {
      calls.push(`setAgentConfig:${n}`);
      agentConfig.set(n, c);
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, agentConfig };
}

let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-model-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const V2_ROW = { id: "claude", name: "claude", kind: "claude", createdAt: "2026-01-01T00:00:00.000Z", home: "terminal", method: null };
type Boot = { agentConfig: Map<string, Record<string, unknown> | undefined>; mgr: ReturnType<typeof createSessionManager>; cfg: Config };
async function bootLikeDaemon(stateDir: string, rc: string | undefined): Promise<Boot> {
  const cfg = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [], ...(rc ? { remoteControl: { model: rc } } : {}) }, join(dir, "c.json"));
  migrateAgentsV2({ dir: stateDir, codexExecutableOk: () => false });
  fillDefaultModels({ dir: stateDir, catalogOf: catalogFor, currentModel: cfg.remoteControl.model ?? null });
  const named = createNamedAgentStore({ dir: stateDir, catalogOf: selectionSourceOf });
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(stateDir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config: cfg, supervisor: fs.sup, store, log: () => {}, waitMs: 0, namedLaunch: (id: string) => named.launchFor(id) ?? undefined, namedAgentInfo: (id: string) => named.getSync(id), pickAgent: (rec: never) => named.pickFor(rec), conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as unknown as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  await mgr.restore();
  await mgr.start("a").catch(() => undefined);
  return { agentConfig: fs.agentConfig, mgr, cfg };
}
const view = (b: Boot) => { const s = b.mgr.list().find((x) => x.name === "a") as unknown as { modelId: string | null; modelListed: boolean | null; modelSource: string | null }; return { arg: modelFor(CLAUDE_CAPABILITIES, b.agentConfig.get("a"), b.cfg.remoteControl.model), modelId: s.modelId, modelListed: s.modelListed, modelSource: s.modelSource }; };
const stopAll = async () => { for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {}); };

const RCS: Array<[string, string | undefined, boolean]> = [["共通の設定なし", undefined, true], ["定義の既定と同じ(sonnet)", "sonnet", true], ["一覧に在る別の値(haiku)", "haiku", true], ["一覧に無い値", "claude-x-20990101", false]];
for (const [label, rc, listed] of RCS) for (const withAgent of [false, true]) for (const v2 of [false, true]) for (const withModel of [false, true]) {
  test(`移行の道: ${label} × agentId ${withAgent ? "在り" : "無し"} × agents.json ${v2 ? "v2" : "無し"} × 記録の model ${withModel ? "在り(opus)" : "無し"}: 1 回目・2 回目・起こし直し後で固定が変わらない`, async () => {
    await mkdir(join(dir, "p"), { recursive: true });
    const row = { name: "a", path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", ...(withAgent ? { agentId: "claude" } : {}), ...(withModel ? { agentConfig: { model: "opus" } } : {}) } as SavedSession;
    await writeFile(join(dir, "sessions.json"), JSON.stringify([row]));
    if (v2) await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW] }));
    const first = await bootLikeDaemon(dir, rc);
    const v1 = view(first);
    if (withModel) assert.deepEqual([v1.arg, v1.modelListed], ["opus", true], "記録の model が最優先");
    else if (rc === undefined) assert.deepEqual([v1.arg, v1.modelId, v1.modelListed, v1.modelSource], ["sonnet", "sonnet", true, "DEFAULT"], "共通の設定無し = 定義の既定(sonnet)に固定");
    else if (listed) assert.deepEqual([v1.arg, v1.modelId, v1.modelListed, v1.modelSource], [rc, rc, true, "DEFAULT"], "一覧に在る値 = その値のまま既定");
    else assert.deepEqual([v1.arg, v1.modelListed, v1.modelSource], [rc, false, "OVERRIDE"], "一覧に無い値 = このセッションだけの指定");
    await stopAll();
    const second = await bootLikeDaemon(dir, rc);
    assert.deepEqual(view(second), v1, "2 回目");
    await stopAll();
    const third = await bootLikeDaemon(dir, "opus"); // center を起こし直す間に共通の設定を替える
    assert.deepEqual(view(third), v1, "起こし直し後（共通の設定を替えても波及しない）");
  });
}

// ---- AP13-18(2): 見られていない場面 ----
// 公開版 v0.1.121 の読み書き（remote-control.ts の modelFor と store の読み書きは JSON のまま）の写し。取得: git show v0.1.121:packages/center/src/remote-control.ts（modelFor）。
const publicModelFor = (agentConfig: Record<string, unknown> | undefined, centerModel: string | undefined): string | undefined => (typeof agentConfig?.model === "string" && agentConfig.model !== "" ? agentConfig.model : centerModel || undefined);
const writeRow = (extra: object = {}) => writeFile(join(dir, "sessions.json"), JSON.stringify([{ name: "a", path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z", ...extra }]));

test("公開版へ戻し、共通の設定を替えてから、もう一度この版へ上げる: 固定した値が替わらない・行が消えない", async () => {
  await mkdir(join(dir, "p"), { recursive: true });
  await writeRow();
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW] }));
  const first = await bootLikeDaemon(dir, "haiku");
  const v1 = view(first);
  await stopAll();
  // 公開版: 記録を読み、共通の設定 opus で起動する値を出し、sessions.json を読み書きし直す（agents.json は公開版は知らない）
  const rows = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.equal(rows.length, 1);
  assert.equal(publicModelFor(rows[0]!.agentConfig, "opus"), "haiku", "公開版でも固定した値で起動する");
  await writeFile(join(dir, "sessions.json"), JSON.stringify(rows));
  const again = await bootLikeDaemon(dir, "opus");
  assert.deepEqual(view(again), v1);
  assert.equal(again.mgr.list().length, 1);
});

test("agents.json が読めない（壊れている）起動: 別のモデルに黙って固定されず、file も書き替えない。直った後の起動で共通の設定の値で固定される", async () => {
  await mkdir(join(dir, "p"), { recursive: true });
  await writeRow();
  await writeFile(join(dir, "agents.json"), "{broken");
  const first = await bootLikeDaemon(dir, "haiku");
  const v1 = view(first);
  assert.equal(await readFile(join(dir, "agents.json"), "utf8"), "{broken");
  assert.notEqual(v1.arg, "sonnet", `壊れた時に別のモデルへ固定しない（${JSON.stringify(v1)}）`);
  const rec = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8"))[0] as SavedSession;
  await stopAll();
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW] }));
  const second = await bootLikeDaemon(dir, "opus");
  assert.equal(view(second).arg, "haiku", `直った後も、元の共通の設定(haiku)の値のまま（途中の記録 ${JSON.stringify(rec.agentConfig ?? null)}）`);
});

test("codex の記録（model 無し / 在り / 一覧に無い）には共通の設定(claude 用)が効かない", async () => {
  await mkdir(join(dir, "p"), { recursive: true });
  for (const m of [undefined, "gpt-5.4", "codex-x-unlisted"]) {
    await writeRow({ agent: "codex", agentId: "codex", ...(m ? { agentConfig: { model: m } } : {}) });
    await rm(join(dir, "agents.json"), { force: true });
    const b = await bootLikeDaemon(dir, "haiku");
    // codex は会話の経路で起きるので supervisor.add には載らない。一覧の値と、保存した記録で見る
    const v = view(b);
    const saved = (JSON.parse(await readFile(join(dir, "sessions.json"), "utf8"))[0] as SavedSession).agentConfig?.model;
    assert.notEqual(v.modelId, "haiku", `codex の記録 ${m ?? "(無し)"} に claude の共通の設定を載せない`);
    assert.notEqual(saved, "haiku");
    if (m) assert.equal(saved, m, "記録の値は変えない");
    await stopAll();
  }
});

test("新しく作った session は定義の既定、「既定に戻す」も定義の既定（共通の設定の後の変更は効かない）", async () => {
  await mkdir(join(dir, "p"), { recursive: true });
  await writeRow({ agentId: "claude" });
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW] }));
  const first = await bootLikeDaemon(dir, "haiku"); // 定義の既定 = haiku で埋まる
  await stopAll();
  const b = await bootLikeDaemon(dir, "opus"); // 共通の設定は後から opus に
  await b.mgr.create({ name: "n1", agentId: "claude", start: false });
  assert.equal(b.agentConfig.get("n1")?.model, "haiku", "新しい session は定義の既定");
  await b.mgr.setModel("a", "opus", { restart: false });
  assert.equal(view(b).arg, "opus");
  await b.mgr.setModel("a", null, { restart: false });
  assert.equal(view(b).arg, "haiku", "既定に戻す = 定義の既定");
  void first;
});

test("エージェントの切り替え（sessions.ts の setAgent「別の定義へ替えたらモデルの上書きを消し、新しい定義の既定に戻す」の設計どおり）: 一覧に無い固定値は移し先の既定になる。定義の削除（引継ぎ）は値を保つ = agent-delete-handover-pin / -public の test", async () => {
  await mkdir(join(dir, "p"), { recursive: true });
  await writeRow({ agentId: "claude", agentConfig: { model: "claude-x-20990101" } });
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, agents: [V2_ROW, { ...V2_ROW, id: "a-2", name: "second", defaultModelId: "haiku" }] }));
  const b = await bootLikeDaemon(dir, "sonnet");
  const before = view(b);
  assert.equal(before.arg, "claude-x-20990101");
  await b.mgr.stop("a");
  await b.mgr.setAgent("a", "a-2", { refusal: () => null });
  const after = view(b);
  assert.deepEqual([after.arg, after.modelListed, after.modelSource], ["haiku", true, "DEFAULT"], "移し先の既定(haiku)");
});
