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
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_LOG: argvLog } },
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
