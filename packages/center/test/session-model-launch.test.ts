// #13: 画面に出るモデル（一覧: modelId・modelLabel・modelListed・modelSource）と、実際に起動した claude の --model（偽の claude が受けた argv）が一致する事を、
// 本物の会話の supervisor + 偽の claude まで通して確かめる。center を作り直した後（restore）の表示と、次の起動の引数も並べる。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession, type SessionManager } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { createCore } from "../src/core.js";
import { createSessionTokens } from "../src/session-auth.js";
import { waitUntil } from "./helpers/wait-until.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-modellaunch-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups.reverse()) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});

type Def = { kind: string; name: string; defaultModelId?: string };
type View = { modelId: string | null; modelLabel: string | null; modelListed: boolean | null; modelSource: string | null };
type Launch = { argv: string[]; pid: number };

let n = 0;
/** 1 つの center。center を作り直す時は同じ dir・定義で newCenter を呼ぶ（記録は file に残る）。 */
function world(defs: Record<string, Def> = { claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" }, "a-c2": { kind: "claude", name: "claude2", defaultModelId: "haiku" } }) {
  const dir = join(ROOT, `w${++n}`);
  const argvLog = join(dir, "argv.log");
  let closeCur: () => Promise<unknown> = async () => {};
  const build = () => {
    const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
    const log = () => {};
    let mgr!: SessionManager;
    const sup = createRemoteControlSupervisor({
      config, log,
      spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
      memoryOf: (name) => mgr.memoryOf(name),
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
    });
    mgr = createSessionManager({
      config, supervisor: sup,
      store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
      agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), log),
      centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
      log, waitMs: 0,
      namedAgentInfo: (id: string) => defs[id] ?? null,
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_LOG: argvLog, FAKE_SLOW_MARK: "SLOW", FAKE_SLOW_MS: "3000" } },
    } as Parameters<typeof createSessionManager>[0]);
    const close = async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); };
    cleanups.push(close);
    closeCur = close;
    return mgr;
  };
  const launches = (): Launch[] => (existsSync(argvLog) ? readFileSync(argvLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Launch) : []);
  /** center を作り直す: 古い center を閉じ、同じ記録で新しい center を作って restore（起きていた物は起動し直される） */
  const rebuild = async () => {
    await closeCur();
    const m = build();
    await m.restore?.();
    return m;
  };
  return { defs, build, rebuild, launches };
}
const modelArg = (l: Launch | undefined): string | null => {
  if (!l) return null;
  const i = l.argv.indexOf("--model");
  return i >= 0 ? l.argv[i + 1]! : null;
};
const view = (m: SessionManager, name: string): View => {
  const s = m.list().find((x) => x.name === name) as unknown as View | undefined;
  assert.ok(s, `session ${name}`);
  return { modelId: s.modelId, modelLabel: s.modelLabel, modelListed: s.modelListed, modelSource: s.modelSource };
};
const connected = (m: SessionManager, name: string) => m.list().find((x) => x.name === name)?.state === "connected";

/** 起動を数えて、最後の起動の --model を返す */
async function lastLaunch(w: ReturnType<typeof world>, count: number): Promise<Launch> {
  return waitUntil(`起動が ${count} 回になる`, () => (w.launches().length >= count ? w.launches()[count - 1] : null), { state: () => w.launches().length });
}

test("claude 1〜3: 既定のまま起動 → 一覧の別のモデルへ替える → 既定に戻す / 作成の時に指定。表示 = 起動の --model = 作り直した後", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a" });
  await waitUntil("a が接続", () => connected(mgr, "a"));
  // 1: 既定
  const l1 = await lastLaunch(w, 1);
  assert.equal(view(mgr, "a").modelId, "sonnet");
  assert.equal(view(mgr, "a").modelSource, "DEFAULT");
  assert.equal(view(mgr, "a").modelListed, true);
  assert.equal(modelArg(l1), "sonnet");
  // 1: 別のモデルへ（起こし直す）
  const r = await mgr.setModel("a", "opus", { restart: true, interrupt: true });
  assert.equal(r.modelRestarted, true);
  const l2 = await lastLaunch(w, 2);
  assert.deepEqual([view(mgr, "a").modelId, view(mgr, "a").modelSource, view(mgr, "a").modelListed], ["opus", "OVERRIDE", true]);
  assert.equal(modelArg(l2), "opus");
  await waitUntil("a が接続", () => connected(mgr, "a") && mgr.list().find((x) => x.name === "a")!.pid === l2.pid);
  // 作り直した後: 表示が同じ・次の起動も opus
  const before = view(mgr, "a");
  mgr = await w.rebuild();
  assert.deepEqual(view(mgr, "a"), before);
  const l3 = await lastLaunch(w, 3);
  assert.equal(modelArg(l3), "opus");
  // 2: 既定に戻す → 次の起動
  await mgr.setModel("a", null, { restart: true, interrupt: true });
  const l4 = await lastLaunch(w, 4);
  assert.deepEqual([view(mgr, "a").modelId, view(mgr, "a").modelSource], ["sonnet", "DEFAULT"]);
  assert.equal(modelArg(l4), "sonnet");
  mgr = await w.rebuild();
  assert.deepEqual([view(mgr, "a").modelId, view(mgr, "a").modelSource], ["sonnet", "DEFAULT"]);
  assert.equal(modelArg(await lastLaunch(w, 5)), "sonnet");
  // 3: 作成の時に指定
  await mgr.create({ name: "b", model: "haiku" });
  const l6 = await lastLaunch(w, 6);
  assert.deepEqual([view(mgr, "b").modelId, view(mgr, "b").modelSource, view(mgr, "b").modelLabel !== null], ["haiku", "OVERRIDE", true]);
  assert.equal(modelArg(l6), "haiku");
});

const pidOf = (m: SessionManager, name: string) => m.list().find((x) => x.name === name)?.pid ?? null;
const settle = (w: ReturnType<typeof world>, m: SessionManager, name: string, count: number) =>
  waitUntil(`起動 ${count} 回目で接続`, () => (w.launches().length === count && connected(m, name) && pidOf(m, name) === w.launches()[count - 1]!.pid ? true : null), { state: () => [w.launches().length, m.list().map((x) => [x.state, x.pid])] });
const shown = (m: SessionManager, name: string) => { const v = view(m, name); return [v.modelId, v.modelSource, v.modelListed]; };

test("claude 4: 作業中に替える（interrupt で中断して起こし直す）。interrupt 無しは起こし直さず、表示だけ替わり次の起動で反映", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a" });
  await settle(w, mgr, "a", 1);
  assert.equal(await mgr.conversationSend?.("a", "SLOW work"), true);
  await waitUntil("working", () => mgr.list()[0]!.activity === "working");
  const r0 = await mgr.setModel("a", "opus", { restart: true, interrupt: false });
  assert.equal(r0.modelRestarted, false);
  assert.equal(w.launches().length, 1, "起こし直していない");
  assert.deepEqual(shown(mgr, "a"), ["opus", "OVERRIDE", true]);
  const r1 = await mgr.setModel("a", "haiku", { restart: true, interrupt: true });
  assert.equal(r1.modelRestarted, true);
  await settle(w, mgr, "a", 2);
  assert.deepEqual(shown(mgr, "a"), ["haiku", "OVERRIDE", true]);
  assert.equal(modelArg(w.launches()[1]), "haiku");
  mgr = await w.rebuild();
  assert.deepEqual(shown(mgr, "a"), ["haiku", "OVERRIDE", true]);
  assert.equal(modelArg(await lastLaunch(w, 3)), "haiku");
});

test("claude 5: 眠っている間に替えて起こす。表示 = 起こした時の --model = 作り直した後", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a" });
  await settle(w, mgr, "a", 1);
  await mgr.sleep("a");
  const r = await mgr.setModel("a", "opus", { restart: true });
  assert.equal(r.modelRestarted, false);
  assert.equal(w.launches().length, 1, "眠っている間は起動しない");
  assert.deepEqual(shown(mgr, "a"), ["opus", "OVERRIDE", true]);
  await mgr.wake("a");
  await settle(w, mgr, "a", 2);
  assert.equal(modelArg(w.launches()[1]), "opus");
  assert.deepEqual(shown(mgr, "a"), ["opus", "OVERRIDE", true]);
  // 眠ったまま center を作り直しても、表示は同じで、起こした時は opus
  await mgr.sleep("a");
  await mgr.setModel("a", null);
  mgr = await w.rebuild();
  assert.deepEqual(shown(mgr, "a"), ["sonnet", "DEFAULT", true]);
  assert.equal(w.launches().length, 2, "眠っているので作り直しでは起きない");
  await mgr.wake("a");
  await lastLaunch(w, 3);
  assert.equal(modelArg(w.launches()[2]), "sonnet");
});

test("claude 6: エージェントの切り替え（同じ種類 = 移し先の既定）", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a", model: "opus" });
  await settle(w, mgr, "a", 1);
  await mgr.setAgent("a", "a-c2", { refusal: () => null });
  assert.deepEqual(shown(mgr, "a"), ["haiku", "DEFAULT", true]);
  mgr = await w.rebuild();
  assert.deepEqual(shown(mgr, "a"), ["haiku", "DEFAULT", true]);
  const last = w.launches().length;
  await lastLaunch(w, last);
  assert.equal(modelArg(w.launches()[last - 1]), "haiku", JSON.stringify(w.launches().map(modelArg)));
});

test("claude 7: 定義の既定を替えても、このセッションの表示も起動も替わらない。新しく作る物だけ替わる", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a" });
  await settle(w, mgr, "a", 1);
  w.defs.claude!.defaultModelId = "opus";
  assert.deepEqual(shown(mgr, "a"), ["sonnet", "DEFAULT", true]);
  mgr = await w.rebuild();
  assert.deepEqual(shown(mgr, "a"), ["sonnet", "DEFAULT", true]);
  const n1 = w.launches().length;
  await lastLaunch(w, n1);
  assert.equal(modelArg(w.launches()[n1 - 1]), "sonnet");
  await mgr.create({ name: "b" });
  await lastLaunch(w, n1 + 1);
  assert.equal(modelArg(w.launches()[n1]), "opus");
  assert.deepEqual(shown(mgr, "b"), ["opus", "DEFAULT", true]);
});

test("claude 10: 一覧に無い名前への変更は断られ、表示も起動も替わらない", async () => {
  const w = world();
  let mgr = w.build();
  await mgr.create({ name: "a", model: "opus" });
  await settle(w, mgr, "a", 1);
  await assert.rejects(mgr.setModel("a", "nope", { restart: true, interrupt: true }), (e: Error & { code?: string }) => e.code === "unknown_model");
  await assert.rejects(mgr.setModel("a", "gpt-5.4", { restart: true, interrupt: true }), (e: Error & { code?: string }) => e.code === "wrong_plugin");
  assert.deepEqual(shown(mgr, "a"), ["opus", "OVERRIDE", true]);
  assert.equal(w.launches().length, 1, "起こし直していない");
  mgr = await w.rebuild();
  assert.deepEqual(shown(mgr, "a"), ["opus", "OVERRIDE", true]);
  assert.equal(modelArg(await lastLaunch(w, 2)), "opus");
});
