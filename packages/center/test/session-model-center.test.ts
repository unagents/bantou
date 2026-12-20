// session のモデルの決まり（#13）: 解決の順・一覧の検査・別の定義への切り替え・既定の変更が既存に波及しない事・旧い記録・再起動後・起動の引数。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { descriptorOf } from "../src/agents/registry.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { AGENT_OPTION_MAX_LENGTH, createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";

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
const jai = descriptorOf("jai")!;
const codexD = descriptorOf("codex")!;
const realProbe = jai.probe;
const realCodexProbe = codexD.probe;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-agent-option-"));
  // JAI の SDK（非公開）は無い host が在る。ここで見るのは設定の保存なので、JAI は使える物とする。
  codexD.probe = async () => ({ ok: true, path: "/fake/codex", source: "config" });
  jai.probe = async () => ({ ok: true, path: "/fake/jai-addon.node", source: "config" });
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  jai.probe = realProbe;
  codexD.probe = realCodexProbe;
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});


// 定義の表（テスト中に既定を替えられる）
const defs: Record<string, { kind: string; name: string; defaultModelId?: string }> = {};
const setupM = () => {
  for (const k of Object.keys(defs)) delete defs[k];
  Object.assign(defs, {
    claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" },
    "a-c2": { kind: "claude", name: "claude2", defaultModelId: "haiku" },
    codex: { kind: "codex", name: "codex", defaultModelId: "gpt-5.4" },
    "a-old": { kind: "claude", name: "old" }, // 既定モデルの無い旧い定義
    jai: { kind: "jai", name: "jai", defaultModelId: "whatever-jai" },
  });
  const fs = fakeSupervisor();
  const logs: string[] = [];
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, centerStore, log: (m: string) => void logs.push(m), waitMs: 0, namedAgentInfo: (id: string) => defs[id] ?? null, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, logs, store, agentStore };
};
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
const find = (m: { list(): { name: string }[] }, n: string) => m.list().find((s) => s.name === n) as unknown as { model: string | null; modelId: string | null; modelListed: boolean | null; modelSource: string | null };

// 共通の例の表: agent-bridge の test/plugins/session-model-table.test.ts と同じ内容（UI・GraphQL・worker の契約の一致）
export const MODEL_CASES: { kind: string; id: string; outcome: "ok" | "unknown_model" | "wrong_plugin" }[] = [
  { kind: "claude", id: "opus", outcome: "ok" },
  { kind: "claude", id: "gpt-5.4", outcome: "wrong_plugin" },
  { kind: "claude", id: "nope", outcome: "unknown_model" },
  { kind: "codex", id: "gpt-5.4", outcome: "ok" },
  { kind: "codex", id: "sonnet", outcome: "wrong_plugin" },
  { kind: "codex", id: "nope", outcome: "unknown_model" },
];

test("表: 作る時の明示のモデルは、一覧の結果どおりに通す・断る（断った時は何も作らない）", async () => {
  for (const c of MODEL_CASES) {
    const { mgr } = setupM();
    const p = mgr.create({ name: "t", agentId: c.kind, model: c.id, start: false });
    if (c.outcome === "ok") {
      await p;
      assert.equal(find(mgr, "t").modelId, c.id);
      assert.equal(find(mgr, "t").modelSource, "OVERRIDE");
    } else {
      await assert.rejects(p, (e: Error & { code?: string }) => e.code === c.outcome && /一覧|の物ではない/.test(e.message));
      assert.equal(mgr.list().length, 0);
    }
  }
});

test("新規: 明示なし = 定義の既定モデル（起動の引数 agentConfig.model に載る）。旧い定義（既定なし）は載らない", async () => {
  const { mgr, agentConfig } = setupM();
  await mgr.create({ name: "n1", agentId: "claude", start: false });
  assert.equal(agentConfig.get("n1")?.model, "sonnet");
  assert.deepEqual([find(mgr, "n1").modelId, find(mgr, "n1").modelSource, find(mgr, "n1").modelListed], ["sonnet", "DEFAULT", true]);
  await mgr.create({ name: "n2", agentId: "codex", start: false });
  assert.equal(agentConfig.get("n2")?.model, "gpt-5.4");
  await mgr.create({ name: "n3", agentId: "a-old", start: false });
  assert.equal(agentConfig.get("n3")?.model, undefined, "旧い定義は CLI の既定");
  await mgr.create({ name: "n4", agentId: "claude", model: "opus", start: false });
  assert.equal(agentConfig.get("n4")?.model, "opus");
});

test("知らないエージェントの id は unknown_agent で断る", async () => {
  const { mgr } = setupM();
  await assert.rejects(mgr.create({ name: "x", agentId: "a-zzz", start: false }), (e: Error & { code?: string }) => e.code === "unknown_agent");
});

test("setModel: 一覧に無い・別の種類は断って保存しない / null で定義の既定に戻る", async () => {
  const { mgr, agentConfig } = setupM();
  await mgr.create({ name: "m", agentId: "claude", start: false });
  await assert.rejects(mgr.setModel("m", "nope"), (e: Error & { code?: string }) => e.code === "unknown_model");
  await assert.rejects(mgr.setModel("m", "gpt-5.4"), (e: Error & { code?: string }) => e.code === "wrong_plugin");
  assert.equal(agentConfig.get("m")?.model, "sonnet");
  await mgr.setModel("m", "opus");
  assert.equal(find(mgr, "m").modelSource, "OVERRIDE");
  assert.equal(agentConfig.get("m")?.model, "opus");
  await mgr.setModel("m", null);
  assert.equal(agentConfig.get("m")?.model, "sonnet");
  assert.equal(find(mgr, "m").modelSource, "DEFAULT");
});

test("エージェントの切り替え: 同じ種類の別の定義でも上書きを消して新しい既定へ / 別の種類は新しい種類の既定", async () => {
  const { mgr, agentConfig } = setupM();
  await mgr.create({ name: "s", agentId: "claude", model: "opus", start: false });
  await mgr.setAgent("s", "a-c2", { refusal: () => null });
  assert.equal(agentConfig.get("s")?.model, "haiku", "同じ種類でも上書きは消える");
  assert.equal(find(mgr, "s").modelSource, "DEFAULT");
  await mgr.setModel("s", "opus");
  await mgr.setAgent("s", "codex", { acknowledgeNewConversation: true, refusal: () => null });
  assert.equal(agentConfig.get("s")?.model, "gpt-5.4");
  assert.equal(find(mgr, "s").modelId, "gpt-5.4");
  await mgr.setAgent("s", "a-old", { acknowledgeNewConversation: true, refusal: () => null });
  assert.equal(agentConfig.get("s")?.model, undefined, "既定の無い旧い定義へ: モデルは持たない");
});

test("定義の既定モデルを替えても、作った時の値のまま（既存の session に波及しない）", async () => {
  const { mgr, agentConfig } = setupM();
  await mgr.create({ name: "d", agentId: "claude", start: false });
  defs.claude!.defaultModelId = "opus";
  assert.equal(find(mgr, "d").modelId, "sonnet");
  await mgr.start("d");
  assert.equal(agentConfig.get("d")?.model, "sonnet");
  await mgr.create({ name: "d2", agentId: "claude", start: false });
  assert.equal(agentConfig.get("d2")?.model, "opus", "新しく作る物は新しい既定");
});

test("旧い記録（モデルの記録なし）は、次の起動で解決した値を書いて固定する。旧い記録の値が一覧に無くても記録は残り、起動は断らない", async () => {
  const { mgr, store, agentConfig } = setupM();
  await mgr.create({ name: "o", agentId: "claude", start: false });
  await mgr.create({ name: "l", agentId: "claude", start: false });
  // 旧い記録に戻す
  const rows = (await store.load()) as SavedSession[];
  for (const r of rows) { delete r.modelId; delete r.modelOverride; if (r.name === "o") delete r.agentConfig; else r.agentConfig = { model: "claude-legacy-x" }; }
  await store.save(rows);
  const s2 = setupM();
  await s2.store.save(rows);
  await s2.mgr.restore?.();
  await s2.mgr.start("o");
  assert.equal(find(s2.mgr, "o").modelId, "sonnet");
  assert.equal(s2.agentConfig.get("o")?.model, "sonnet");
  await s2.mgr.start("l");
  assert.equal(s2.agentConfig.get("l")?.model, "claude-legacy-x", "旧い記録専用の値は今までどおり");
  assert.equal(find(s2.mgr, "l").modelListed, false);
  void agentConfig; void mgr;
});

test("定義の既定が一覧に無いと分かった時だけ、起動を理由つきで断る（記録は残す）", async () => {
  const { mgr } = setupM();
  defs["a-c2"]!.defaultModelId = "gone-model";
  await mgr.create({ name: "g", agentId: "a-c2", start: false });
  assert.equal(find(mgr, "g").modelId, "gone-model");
  assert.equal(find(mgr, "g").modelListed, false);
  await assert.rejects(mgr.start("g"), /一覧に無い/);
});

test("JAI（一覧が無い）: 値のまま通し、起動も断らない", async () => {
  const { mgr, agentConfig } = setupM();
  await mgr.create({ name: "j", agentId: "jai", start: false });
  assert.equal(agentConfig.get("j")?.model, "whatever-jai");
  assert.equal(find(mgr, "j").modelListed, null);
  await mgr.setModel("j", "any-model-1");
  assert.equal(agentConfig.get("j")?.model, "any-model-1");
  await mgr.start("j");
});

test("再起動の後も、記録（modelId・上書き）が残る", async () => {
  const { mgr, store } = setupM();
  await mgr.create({ name: "r", agentId: "claude", model: "haiku", start: false });
  const rows = (await store.load()) as SavedSession[];
  assert.equal(rows[0]?.modelId, "haiku");
  assert.equal(rows[0]?.modelOverride, true);
  assert.equal((rows[0]?.agentConfig as { model?: string }).model, "haiku");
});

test("GraphQL: createSession / setSessionModel の断りは extensions.agentCode に理由の種類が付き、共通の表と同じ結果になる", async () => {
  const { mgr } = setupM();
  const ctx = { services: { sessions: mgr, resession: {} } } as never;
  const call = (n: string, a: Record<string, unknown>) => (mutationResolvers[n] as (p: unknown, a: unknown, c: unknown) => Promise<any>)(null, a, ctx);
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { extensions?: { agentCode?: string } }).extensions?.agentCode ?? "NO_CODE"; } };
  let i = 0;
  for (const c of MODEL_CASES) {
    assert.equal(await code(call("createSession", { name: `g${++i}`, agentId: c.kind, model: c.id })), c.outcome, `create ${c.kind}:${c.id}`);
  }
  assert.equal(await code(call("createSession", { name: "gz", agentId: "a-nothing" })), "unknown_agent");
  const s = await call("createSession", { name: "gx" });
  assert.equal(s.modelId, "sonnet", "引数なしの旧い画面は既定のエージェントと既定モデル");
  assert.equal(await code(call("setSessionModel", { name: "gx", model: "nope" })), "unknown_model");
  assert.equal(await code(call("setSessionModel", { name: "gx", model: "gpt-5.4" })), "wrong_plugin");
  const r = await call("setSessionModel", { name: "gx", model: "opus" });
  assert.deepEqual([r.modelId, r.modelLabel, r.modelListed, r.modelSource], ["opus", "Opus", true, "OVERRIDE"]);
});

test("wake も起動の検査を通る: 眠っている session の定義の既定が一覧に無ければ起こさず断る", async () => {
  const { mgr } = setupM();
  await mgr.create({ name: "w1", agentId: "claude", start: false });
  await mgr.sleep("w1");
  defs.claude!.defaultModelId = "gone-model";
  const rows = [] as unknown[]; void rows;
  // 記録のモデルを一覧に無い物にする（一覧から消えた状態）
  await mgr.setModel("w1", null);
  assert.equal(find(mgr, "w1").modelListed, false);
  await assert.rejects(mgr.wake("w1"), /一覧に無い/);
  assert.equal(mgr.list().find((s) => s.name === "w1")?.sleeping, true, "眠ったまま");
});

test("setModel(null, restart): 定義の既定が一覧に無ければ断り、記録は変えない", async () => {
  const { mgr } = setupM();
  await mgr.create({ name: "d1", agentId: "claude", model: "opus", start: false });
  defs.claude!.defaultModelId = "gone-model";
  await assert.rejects(mgr.setModel("d1", null, { restart: true }), /一覧に無い/);
  assert.deepEqual([find(mgr, "d1").modelId, find(mgr, "d1").model], ["opus", "opus"]);
  // restart 無しは今までどおり保存できる（起動の時に断る）
  await mgr.setModel("d1", null);
  assert.equal(find(mgr, "d1").modelListed, false);
});

test("setAgent: 動いている session を、既定が一覧に無い定義へ替える時は断り、記録は変えない", async () => {
  const { mgr } = setupM();
  defs["a-c2"]!.defaultModelId = "gone-model";
  await mgr.create({ name: "s1", agentId: "claude", start: true });
  // 動いていなければ test を落とす（何も確かめずに通さない）
  assert.notEqual(mgr.list().find((s) => s.name === "s1")?.state, "stopped", "前提: session が動いている");
  await assert.rejects(mgr.setAgent("s1", "a-c2", { refusal: () => null, acknowledgeNewConversation: true } as never), /一覧に無い/);
  assert.equal(find(mgr, "s1").modelId, "sonnet");
});

test("id と値の食い違い（前の版が値だけ替えた）は、起動で値を正として id を直す", async () => {
  const a = setupM();
  await a.mgr.create({ name: "m1", agentId: "claude", model: "opus", start: false });
  const rows = (await a.store.load()) as SavedSession[];
  for (const r of rows) r.agentConfig = { ...(r.agentConfig ?? {}), model: "haiku" };
  await a.store.save(rows);
  const b = setupM();
  await b.store.save(rows);
  await b.mgr.restore?.();
  await b.mgr.start("m1");
  assert.equal(b.agentConfig.get("m1")?.model, "haiku");
  assert.equal(find(b.mgr, "m1").modelId, "haiku");
});

test("値が無く id だけ在る記録は、起動で定義の既定へ解決し直す（画面も起動の引数も一致）", async () => {
  const a = setupM();
  await a.mgr.create({ name: "v1", agentId: "claude", model: "opus", start: false });
  const rows = (await a.store.load()) as SavedSession[];
  for (const r of rows) delete r.agentConfig;
  await a.store.save(rows);
  const b = setupM();
  await b.store.save(rows);
  await b.mgr.restore?.();
  assert.equal(find(b.mgr, "v1").modelId, "sonnet", "起動前の画面も値を正とする");
  await b.mgr.start("v1");
  assert.equal(b.agentConfig.get("v1")?.model, "sonnet");
  assert.equal(find(b.mgr, "v1").modelId, "sonnet");
});

test("変更の event: 原因（agent-deleted）は削除の引き継ぎで動いた時だけ付く", async () => {
  const events: { reason: string; name: string; cause?: string }[] = [];
  for (const k of Object.keys(defs)) delete defs[k];
  Object.assign(defs, { claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" }, "a-c2": { kind: "claude", name: "claude2", defaultModelId: "haiku" } });
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, log: () => {}, waitMs: 0, namedAgentInfo: (id: string) => defs[id] ?? null, events: { publish: (e: never) => void events.push(e) }, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  await mgr.create({ name: "e1", agentId: "claude", start: false });
  await mgr.setModel("e1", "opus");
  assert.ok(events.some((e) => e.reason === "updated" && e.name === "e1"));
  assert.ok(events.every((e) => e.cause === undefined), "通常の変更に原因は付かない");
  const rows = (await store.load()) as SavedSession[];
  for (const r of rows) r.agentId = "a-c2"; // 引き継ぎが定義を動かした形
  await store.save(rows);
  events.length = 0;
  await mgr.reloadFromDisk();
  assert.deepEqual(events.map((e) => [e.reason, e.name, e.cause]), [["updated", "e1", "agent-deleted"]]);
});
