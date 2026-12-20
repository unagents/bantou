// D134: 起動の前のモデルの門は、manager の中の supervisor.start の呼び出し 1 か所（startGuarded）にまとめる。
// 起動の入口の門を通った後で、止める・起動に失敗する間に記録の解決（定義の既定）が変わっても、巻き戻し・起こし直しの起動が門を通る。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { waitUntil } from "./helpers/wait-until.js";

const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-model-gate1-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** 動かす間に定義の既定が変わる（plain は初め既定が無い = 起動の値の無い記録が通る）。 */
const defs: Record<string, { kind: string; name: string; defaultModelId?: string }> = {
  plain: { kind: "claude", name: "plain" },
  claude: { kind: "claude", name: "claude", defaultModelId: "sonnet" },
};
const UNLISTED = /一覧に無いので起動しない/;

function setup() {
  defs.plain = { kind: "claude", name: "plain" };
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const hooks: { live?: boolean; onStop?: () => void; failNextStart?: () => void } = {};
  const sup = {
    add: (p: ProjectConfig) => { map.set(p.name, { project: p.name, path: p.path, state: hooks.live ? "connected" : "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus); },
    remove: async (n: string) => { map.delete(n); },
    start: async (n: string) => {
      calls.push(`start:${n}`);
      if (hooks.failNextStart) { const f = hooks.failNextStart; delete hooks.failNextStart; f(); throw new Error("起動できない（test）"); }
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    stop: async (n: string) => { const s = map.get(n)!; if (!hooks.live) s.state = "stopped"; hooks.onStop?.(); return { ...s }; },
    setAgentConfig: () => {},
    setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  const logs: string[] = [];
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: sup, store: inner, agentStore, centerStore, log: (m: string) => void logs.push(m), waitMs: 0, namedAgentInfo: (id: string) => (defs[id] as never) ?? null } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { mgr, calls, logs, hooks, map, inner };
}
const unlistDefault = () => { defs.plain!.defaultModelId = "removed-model"; };
const settle = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)));
async function running(extra: Partial<SavedSession> = {}) {
  const t = setup();
  // create は claude を会話の session にする（supervisor.start を通らない）。記録を直に置いて restore し、端末の supervisor の道で動かす
  await t.inner.save([{ name: "s", path: join(dir, "ws", "s"), agentId: "plain", agent: "claude", ...extra } as SavedSession]);
  // 端末で動いている形（状態が connected の登録）で復帰する。会話の道への引き継ぎ（止まっている session の初回）を通さない
  t.hooks.live = true;
  await t.mgr.restore();
  t.calls.length = 0;
  assert.equal(t.map.get("s")!.state, "connected", t.logs.join(" | ") + " / " + t.calls.join(","));
  return t;
}
const startsOf = (t: { calls: string[] }) => t.calls.filter((c) => c === "start:s").length;

test("D134 setAgent の巻き戻し: 入れ替え先の起動に失敗し、元の記録が断られる物になっていたら、元の agent でも起動しない", async () => {
  const t = await running();
  const before = startsOf(t);
  t.hooks.failNextStart = unlistDefault;
  const why = await settle(t.mgr.setAgent("s", "claude", { acknowledgeNewConversation: true, refusal: () => null } as never));
  assert.match(why ?? "", /元に戻した/);
  assert.equal(startsOf(t) - before, 1, `失敗した 1 回だけ（巻き戻しの起動をしない）: ${t.logs.join(" | ")}`);
  assert.equal(t.logs.filter((l) => UNLISTED.test(l)).length, 1, "理由は log に 1 回");
});

test("D134 リセッションの巻き戻し: 新しい会話の起動に失敗し、元の記録が断られる物になっていたら、元の会話でも起動しない", async () => {
  const t = await running();
  const before = startsOf(t);
  t.hooks.failNextStart = unlistDefault;
  const why = await settle(t.mgr.restartFresh("s"));
  assert.match(why ?? "", /起動できない（test）/);
  assert.equal(startsOf(t) - before, 1, `失敗した 1 回だけ（元の会話の起動をしない）: ${t.logs.join(" | ")}`);
});

test("D134 setModel の起こし直し: 止めている間に記録が断られる物になったら、起こし直さない（返事に理由 1 回）", async () => {
  const t = await running();
  const before = startsOf(t);
  t.hooks.onStop = unlistDefault;
  const r = (await t.mgr.setModel("s", null, { restart: true } as never)) as unknown as { modelRestarted: boolean | null; modelRestartReason: string | null };
  assert.equal(startsOf(t) - before, 0, `起動しない: ${t.logs.join(" | ")}`);
  assert.equal(r.modelRestarted, false);
  assert.equal((r.modelRestartReason ?? "").split("一覧に無いので起動しない").length - 1, 1, `理由は 1 回: ${r.modelRestartReason}`);
});

test("D134 門を通った直後の起動で、理由が 2 回出ない（一覧に無い既定: start は 1 回の断り）", async () => {
  const t = await running();
  await t.mgr.stop("s");
  unlistDefault();
  const why = await settle(t.mgr.start("s"));
  assert.equal((why ?? "").split("一覧に無いので起動しない").length - 1, 1, why ?? "");
});

test("D134 新しい会話の起動（リセッション）: 止める間に記録が断られる物になったら、会話の id を記録から消す前に断る", async () => {
  const t = await running({ conversationId: "conv-old" });
  const before = startsOf(t);
  t.hooks.onStop = unlistDefault;
  const why = await settle(t.mgr.restartFresh("s"));
  assert.match(why ?? "", UNLISTED);
  assert.equal(startsOf(t) - before, 0, `起動しない: ${t.logs.join(" | ")}`);
  // 門の固定（modelId を書く）の保存が済んでから、記録の会話の id を見る
  const rec = await waitUntil("門の固定が保存される", async () => ((await t.inner.load()).find((r) => r.name === "s" && r.modelId === "removed-model")));
  assert.equal(rec.conversationId, "conv-old", `会話の id が記録に残る: ${JSON.stringify(rec)}`);
});
