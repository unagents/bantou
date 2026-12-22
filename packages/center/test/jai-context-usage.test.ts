/**
 * JAI の使用量（Issue #23）の Center 側。使用量の経路（橋の jaiUsage → agentEvents → tracker → 一覧・購読）だけを通り、
 * 会話の hub（stream・履歴）には 1 件も入らない。Claude / Codex の context event の出力は develop と同じ。
 * 削除→同名の作り直し・リセッション・眠り→起き・モデル変更は、本物の SessionManager（usage-wiring と同じ配線）を通す。
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { setJaiModelsReaderForTest } from "../src/agent-catalogs.js";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import type { AgentEvent } from "../src/agents/types.js";
import { setProbeForTest } from "../src/agents/registry.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { parseConfig } from "../src/config.js";
import { createContextUsageTracker, jaiUsageKey, type UsageTarget } from "../src/context-usage.js";
import { createEventHub } from "../src/events.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import { createStartedManager } from "./helpers/started-manager.js";
import { wireContextUsage } from "../src/usage-wiring.js";
import { JAI_SDK_PINNED_VERSION } from "../src/agents/jai/sdk.js";

type Report = Parameters<ReturnType<typeof createConversationAgentEvents>["jaiUsage"]>[0];

test("橋: JAI の値・測れないは usage だけ（percent は null、数値の置き物なし）。Claude / Codex の context event は develop と同じ出力", () => {
  const got: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (e) => got.push(...e), now: () => 5 });
  b.jaiUsage({ measured: true, usedTokens: 12440, runModel: "m1", runAgeMs: 3 });
  b.jaiUsage({ measured: false, runModel: null, runAgeMs: 0 });
  assert.deepEqual(got, [
    { type: "usage", at: 5, usedTokens: 12440, windowTokens: null, percent: null, runModel: "m1", runAgeMs: 3 },
    { type: "usage", at: 5, usedTokens: null, windowTokens: null, percent: null, clear: true, runModel: null, runAgeMs: 0 },
  ]);
  // golden（develop d89c1906 の出力そのまま）
  got.length = 0;
  b.onEvent({ at: 7, kind: "context", totalTokens: 100, percentage: 10, windowTokens: 1000, model: "claude-x" });
  b.onEvent({ at: 8, kind: "context", totalTokens: 200, percentage: 0 });
  assert.deepEqual(got, [
    { type: "usage", at: 7, usedTokens: 100, windowTokens: 1000, percent: 10, model: "claude-x" },
    { type: "usage", at: 8, usedTokens: 200, windowTokens: null, percent: 0 },
  ]);
});

test("JAI の知らせは会話の hub（stream・履歴）に 1 件も出ず、購読（agentEvents）には届く", () => {
  const budget = createBufferBudget();
  const hub = createConversationHub({ budget });
  const agentEvents = createAgentEventHub();
  const subs: AgentEvent[] = [];
  agentEvents.subscribe((_n, evs) => subs.push(...evs));
  const hubSeen: string[] = [];
  hub.subscribe("j", hub.page("j", { latest: true }, 1).headSeq, hub.epoch, (i) => hubSeen.push(i.kind));
  const b = createConversationAgentEvents({ publish: (e) => agentEvents.publish("j", e) });
  b.jaiUsage({ measured: true, usedTokens: 1, runModel: null, runAgeMs: 0 });
  b.jaiUsage({ measured: false, runModel: null, runAgeMs: 0 });
  assert.equal(subs.length, 2);
  assert.deepEqual(hubSeen, []);
  assert.equal(hub.page("j", { latest: true }, 50).events.length, 0);
});

const T0 = Date.parse("2026-11-03T10:00:00.000Z");
const mk = () => {
  const hub = createAgentEventHub();
  const targets = new Map<string, UsageTarget>();
  let clock = T0 + 1000;
  const tracker = createContextUsageTracker({ targets: () => [...targets.values()], onChange: () => {}, now: () => clock });
  tracker.attach(hub);
  const set = (name: string, model: string | null, startedAt = "2026-11-03T10:00:00.000Z") => {
    targets.set(name, { name, path: "/x", startedAt, running: true, freshStart: true, key: jaiUsageKey("jai", model)! });
  };
  const get = (name: string) => {
    const t = targets.get(name)!;
    return tracker.get(name, { startedAt: t.startedAt, freshStart: true, key: t.key! });
  };
  const val = (at: number, n: number, extra: Partial<Extract<AgentEvent, { type: "usage" }>> = {}): AgentEvent => ({ type: "usage", at, usedTokens: n, windowTokens: null, percent: null, ...extra });
  const clear = (at: number, extra: Partial<Extract<AgentEvent, { type: "usage" }>> = {}): AgentEvent => ({ type: "usage", at, usedTokens: null, windowTokens: null, percent: null, clear: true, ...extra });
  return { hub, targets, set, get, tracker, val, clear, at: (t: number) => void (clock = t) };
};

test("遅い値: m1 で 100 → m2 に変更 → 旧い run（m1 始まり）の 777 は、時刻が変更の前でも後でも捨てる", () => {
  const r = mk();
  r.set("j", "m1");
  r.tracker.bump("j");
  r.hub.publish("j", [r.val(T0 + 2000, 100, { runModel: "m1", runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 100);
  r.at(T0 + 5000);
  r.set("j", "m2");
  r.tracker.bump("j");
  assert.equal(r.get("j"), null);
  r.hub.publish("j", [r.val(T0 + 4000, 777, { runModel: "m1", runAgeMs: 10 })]); // at は変更の前
  r.hub.publish("j", [r.val(T0 + 9000, 777, { runModel: "m1", runAgeMs: 10 })]); // at は変更の後
  r.hub.publish("j", [r.clear(T0 + 9500, { runModel: "m1" })]);
  assert.equal(r.get("j"), null);
  r.hub.publish("j", [r.val(T0 + 9600, 5, { runModel: "m2", runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 5);
});

test("A→B→A: 旧い A の run の答えは捨て、戻した後の A の run は受ける", () => {
  const r = mk();
  r.set("j", "A");
  r.tracker.bump("j");
  r.at(T0 + 3000);
  r.set("j", "B");
  r.tracker.bump("j");
  r.at(T0 + 4000);
  r.set("j", "A");
  r.tracker.bump("j");
  // 旧い A の run: 変更より前（T0+2500 頃）に始まり、T0+4500 に答えた（経過 2000ms）
  r.hub.publish("j", [r.val(T0 + 4500, 777, { runModel: "A", runAgeMs: 2000 })]);
  assert.equal(r.get("j"), null);
  r.hub.publish("j", [r.clear(T0 + 4600, { runModel: "A", runAgeMs: 2100 })]); // 旧い「測れない」も何も消さない
  r.hub.publish("j", [r.val(T0 + 5000, 42, { runModel: "A", runAgeMs: 100 })]);
  assert.equal(r.get("j")?.usedTokens, 42);
  r.hub.publish("j", [r.val(T0 + 5100, 777, { runModel: "A", runAgeMs: 2000 })]);
  assert.equal(r.get("j")?.usedTokens, 42, "旧い A の答えで戻らない");
});

test("時計: at は Center が受け取った時刻。別の process の時刻（遠い過去・未来）を載せても、正しい値も測れないも捨てない", () => {
  const r = mk();
  r.set("j", "m1", "2026-11-03T10:00:00.000Z");
  r.tracker.bump("j");
  // 値の知らせは runAgeMs（経過）だけを運ぶ。送り手の壁時計は載らない
  r.hub.publish("j", [r.val(T0 + 2000, 10, { runModel: "m1", runAgeMs: 500 })]);
  assert.equal(r.get("j")?.usedTokens, 10);
  r.hub.publish("j", [r.clear(T0 + 2100, { runModel: "m1", runAgeMs: 50 })]);
  assert.equal(r.get("j"), null, "測れないは前の値を消す（捨てない）");
  r.hub.publish("j", [r.val(T0 + 2200, 11, { runModel: "m1", runAgeMs: 0 })]);
  assert.equal(r.get("j")?.usedTokens, 11);
  // 起動の時刻（Center の時計）より前に始まった run は別の起動のもの
  r.set("j", "m1", "2026-11-03T10:05:00.000Z");
  r.hub.publish("j", [r.val(T0 + 300_500, 99, { runModel: "m1", runAgeMs: 600_000 })]);
  assert.equal(r.get("j"), null);
});

test("run の情報が欠けた・不正な値（測れた）は出さない: runModel 無し / runAgeMs が NaN・-5・無し / 両方無し（m1 で 100 → m2 に変更 → 旧い run の 777）", () => {
  const r = mk();
  r.set("j", "m1");
  r.tracker.bump("j");
  r.hub.publish("j", [r.val(T0 + 2000, 100, { runModel: "m1", runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 100);
  r.at(T0 + 5000);
  r.set("j", "m2");
  r.tracker.bump("j");
  const bad: Array<Partial<Extract<AgentEvent, { type: "usage" }>>> = [
    {},
    { runModel: "m2" },
    { runModel: "m2", runAgeMs: Number.NaN },
    { runModel: "m2", runAgeMs: -5 },
    { runModel: "m2", runAgeMs: Number.POSITIVE_INFINITY },
    { runAgeMs: 10 },
    { runModel: "m1", runAgeMs: 10 },
  ];
  for (const extra of bad) {
    r.hub.publish("j", [r.val(T0 + 9000, 777, extra)]);
    assert.equal(r.get("j"), null, JSON.stringify(extra));
  }
  r.hub.publish("j", [r.val(T0 + 9100, 5, { runModel: "m2", runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 5);
});

test("測れない（clear）: 情報が欠けていれば前の値を消し、旧い run の物と分かれば捨てる", () => {
  const r = mk();
  r.set("j", "m1");
  r.tracker.bump("j");
  for (const extra of [{}, { runModel: "m1" }, { runAgeMs: Number.NaN }, { runModel: "m1", runAgeMs: -1 }]) {
    r.hub.publish("j", [r.val(T0 + 2000, 100, { runModel: "m1", runAgeMs: 10 })]);
    assert.equal(r.get("j")?.usedTokens, 100);
    r.hub.publish("j", [r.clear(T0 + 2100, extra)]);
    assert.equal(r.get("j"), null, `欠け: ${JSON.stringify(extra)}`);
  }
  r.hub.publish("j", [r.val(T0 + 2000, 100, { runModel: "m1", runAgeMs: 10 })]);
  r.hub.publish("j", [r.clear(T0 + 2100, { runModel: "m2", runAgeMs: 10 })]); // 別のモデルの run = 旧い
  r.hub.publish("j", [r.clear(T0 + 2100, { runModel: "m1", runAgeMs: 100_000 })]); // 起動より前に始まった run = 旧い
  assert.equal(r.get("j")?.usedTokens, 100, "旧い run の測れないでは消えない");
});

test("既定のままの session（model なし）の run は runModel: null で値が出る。モデルを持つ session の null の run は旧い", () => {
  const r = mk();
  r.set("j", null);
  r.tracker.bump("j");
  r.hub.publish("j", [r.val(T0 + 2000, 42, { runModel: null, runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 42);
  r.set("j", "m1");
  r.tracker.bump("j");
  r.hub.publish("j", [r.val(T0 + 3000, 43, { runModel: null, runAgeMs: 10 })]);
  assert.equal(r.get("j"), null);
});

test("sweep: いなくなった session の since を消す（同名で作り直した時に、前の世代の時刻が残らない）", () => {
  const r = mk();
  r.at(T0 + 50_000);
  r.set("j", "m1");
  r.tracker.bump("j"); // since = T0 + 50000
  // 値は 1 件も届いていない（seen に名前が無い）まま居なくなる = since だけが残る形
  r.targets.delete("j");
  r.tracker.sweep();
  r.at(T0 + 1000);
  r.set("j", "m1"); // 作り直し（bump 無し）。前の since が残っていれば、下の T0+2000 の run は旧いと見なされて捨てられる
  r.hub.publish("j", [r.val(T0 + 2000, 2, { runModel: "m1", runAgeMs: 10 })]);
  assert.equal(r.get("j")?.usedTokens, 2);
});

// ---- 本物の SessionManager（usage-wiring と同じ配線）----
let dir: string;
/** center の確かめを通す為の、SDK の置き場の偽物（repo の .jai-sdk/<版>/。作った時だけ後で消す。SDK の中身は無い）。 */
// JAI の一覧は置き場の models.json から読む（#112）。この host に SDK が在っても結果が変わらない様、無い物として固定する
beforeEach(() => { setJaiModelsReaderForTest(() => null); });
afterEach(() => { setJaiModelsReaderForTest(null); });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-jai-usage-"));
});
/** test が替える環境変数の、元の値（後で戻す。元が無ければ消す）。 */
const ENV = ["JAI_ADDON_PATH", "NODE_PATH"] as const;
const before = new Map(ENV.map((k) => [k, process.env[k]]));
afterEach(async () => {
  for (const k of ENV) {
    const v = before.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  (createRequire(import.meta.url)("node:module") as unknown as { _initPaths(): void })._initPaths();
  setProbeForTest("jai", { ok: false, reason: "test 後" });
  await new Promise((r) => setTimeout(r, 50));
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test("sessions の API: 値 → モデル変更 → 旧い run の答え / 削除→同名の作り直し / リセッション / 眠り→起き で JAI の表示が戻らない", { timeout: 30_000 }, async () => {
  const map = new Map<string, RcStatus>();
  const addSup = (n: string) => map.set(n, { project: n, path: join(dir, n), state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null } as RcStatus);
  let seq = 0;
  const supervisor = {
    add: (p: { name: string }) => void addSup(p.name),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      const s = map.get(n)!;
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = new Date(Date.now() + ++seq).toISOString();
      return { ...s };
    },
    stop: async (n: string) => {
      const s = map.get(n)!;
      s.state = "stopped";
      s.pid = null;
      return { ...s };
    },
    setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {}, setAgentConfig: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  await writeFile(join(dir, "sessions.json"), "[]");
  await writeFile(join(dir, "agent-sessions.json"), "[]");
  const config = parseConfig({ workspace: join(dir, "ws") }, join(dir, "c.json"));
  const events = createEventHub();
  const agentEvents = createAgentEventHub();
  let mgr: ReturnType<typeof createSessionManager>;
  const { contextUsage } = wireContextUsage({ agentEvents, list: () => mgr.list(), publishContext: (name) => events.publish({ reason: "context", name }) });
  mgr = createSessionManager({
    config, supervisor, events, log: () => {}, waitMs: 0,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    contextUsage: (n, now) => contextUsage.get(n, now),
    onUsageEpoch: (n) => contextUsage.bump(n),
  });
  // create / restore は JAI の確かめ（probeAgents）を自分で走らせる。SDK の偽物は repo の root（.jai-sdk/）でなく、この test の一時 dir に置き、
  // addon は JAI_ADDON_PATH、SDK の package は NODE_PATH（既存の探し方）で見つけさせる。本体に環境変数・設定は足さない。
  const nm = join(dir, "nm");
  const pkg = join(nm, "@jai-tools", "agent-sdk");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(join(pkg, "dist", "index.js"), "export {};\n");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: JAI_SDK_PINNED_VERSION, exports: { ".": "./dist/index.js" } }));
  const addon = join(dir, process.platform === "darwin" ? `jai-addon.darwin-${process.arch}.node` : `jai-addon.${process.platform}-${process.arch}.node`);
  await writeFile(addon, "x");
  process.env.JAI_ADDON_PATH = addon;
  process.env.NODE_PATH = nm;
  (createRequire(import.meta.url)("node:module") as unknown as { _initPaths(): void })._initPaths();
  await mgr.restore();
  map.clear();
  setProbeForTest("jai", { ok: true, path: addon, source: "test" });
  const mkJai = async (): Promise<void> => {
    await mgr.create({ name: "j1", path: join(dir, "j1"), agent: "jai", start: false });
    await mgr.setModel("j1", "m1");
    if (supervisor.status("j1").state !== "connected") await supervisor.start("j1");
  };
  await mkJai();
  const info = () => mgr.list().find((s) => s.name === "j1");
  assert.equal(info()?.agent, "jai", "JAI の session が一覧に在る");
  const bridge = createConversationAgentEvents({ publish: (e) => agentEvents.publish("j1", e) });
  const send = (r: Report) => bridge.jaiUsage(r);
  const wait = () => new Promise((r) => setTimeout(r, 30));

  await wait();
  send({ measured: true, usedTokens: 100, runModel: "m1", runAgeMs: 1 });
  assert.deepEqual([info()?.contextUsage?.usedTokens, info()?.contextUsage?.windowTokens, info()?.contextUsage?.percent], [100, null, null]);
  await wait();
  await mgr.setModel("j1", "m2");
  assert.equal(info()?.contextUsage, null, "モデルを変えたら消える");
  send({ measured: true, usedTokens: 777, runModel: "m1", runAgeMs: 1 });
  send({ measured: true, usedTokens: 777, runModel: "m1", runAgeMs: Number.NaN });
  assert.equal(info()?.contextUsage, null, "旧い run の答えで戻らない");
  // A→B→A
  await mgr.setModel("j1", "m1");
  await wait();
  send({ measured: true, usedTokens: 888, runModel: "m1", runAgeMs: 100_000 });
  assert.equal(info()?.contextUsage, null, "旧い A の run の答えで戻らない");
  send({ measured: true, usedTokens: 5, runModel: "m1", runAgeMs: 0 });
  assert.equal(info()?.contextUsage?.usedTokens, 5);

  // リセッション・眠り→起き
  await mgr.restartFresh("j1").catch(() => {}); // JAI の子 process は無い（起動は失敗してよい。起動の世代が進む事を見る）
  assert.equal(info()?.contextUsage, null);
  await wait();
  send({ measured: true, usedTokens: 6, runModel: "m1", runAgeMs: 0 });
  assert.equal(info()?.contextUsage?.usedTokens, 6);
  await mgr.sleep("j1");
  await mgr.wake("j1").catch(() => {});
  assert.equal(info()?.contextUsage, null);
  send({ measured: false, runModel: "m1", runAgeMs: 0 });
  assert.equal(info()?.contextUsage, null);

  // 削除 → 同名の作り直し
  await wait();
  send({ measured: true, usedTokens: 7, runModel: "m1", runAgeMs: 0 });
  assert.equal(info()?.contextUsage?.usedTokens, 7);
  await mgr.delete("j1");
  contextUsage.sweep();
  assert.equal(info(), undefined);
  await mkJai();
  assert.equal(info()?.contextUsage, null, "同名の作り直しで旧い表示が残らない");
  await wait();
  send({ measured: true, usedTokens: 8, runModel: "m1", runAgeMs: 0 });
  assert.equal(info()?.contextUsage?.usedTokens, 8);
  for (const n of mgr.list().map((s) => s.name)) await mgr.stop(n).catch(() => {});
});

test("配線: JAI の会話の実行子が出した知らせが、SessionManager の一覧に出る（hub には入らない）。測れない・モデル変更で消える", { timeout: 30_000 }, async () => {
  const nm = join(dir, "nm"), pkg = join(nm, "@jai-tools", "agent-sdk"), addon = join(dir, `jai-addon.${process.platform}-${process.arch}.node`);
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(join(pkg, "dist", "index.js"), "export {};\n");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: JAI_SDK_PINNED_VERSION, exports: { ".": "./dist/index.js" } }));
  await writeFile(addon, "x");
  process.env.JAI_ADDON_PATH = addon;
  process.env.NODE_PATH = nm;
  (createRequire(import.meta.url)("node:module") as unknown as { _initPaths(): void })._initPaths();
  const map = new Map<string, RcStatus>();
  const base: Record<string | symbol, unknown> = {
    add: (p: { name: string; path: string }) => void map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, lastError: null } as unknown as RcStatus),
    remove: async (n: string) => void map.delete(n),
    stop: async (n: string) => ({ ...map.get(n) }),
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  };
  const supervisor = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  const agentEvents = createAgentEventHub();
  let mgr: ReturnType<typeof createSessionManager>;
  const { contextUsage } = wireContextUsage({ agentEvents, list: () => mgr.list(), publishContext: () => {} });
  // 記録を読み終えるまでの門（#11）: restore を書かない test なので、最初の操作の前に 1 回 restore する manager にする
  mgr = createStartedManager({
    config: parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json")),
    supervisor, log: () => {}, waitMs: 0,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    contextUsage: (n, now) => contextUsage.get(n, now),
    onUsageEpoch: (n) => contextUsage.bump(n),
    onConversationAgentEvents: (n, evs) => agentEvents.publish(n, evs),
    conversation: { jaiPath: process.execPath, jaiPrefixArgs: [fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url))] },
  } as Parameters<typeof createSessionManager>[0]);
  const until = async (f: () => boolean) => {
    const end = Date.now() + 8000;
    while (!f()) {
      if (Date.now() > end) throw new Error("timeout");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  try {
    await mgr.create({ name: "j2", agent: "jai" });
    const conv = () => mgr.conversationOf?.("j2");
    await until(() => conv()?.supervisor.state === "ready");
    const used = () => mgr.list().find((s) => s.name === "j2")?.contextUsage ?? null;
    const say = async (text: string) => {
      await until(() => conv()?.supervisor.state === "ready");
      assert.equal(await mgr.conversationSend?.("j2", text), true);
    };
    assert.equal(used(), null);
    await say("usage:12440");
    await until(() => used() !== null);
    assert.deepEqual([used()?.usedTokens, used()?.windowTokens, used()?.percent], [12440, null, null]);
    assert.ok(!(conv()?.hub.page("j2", { latest: true }, 200).events ?? []).some((e) => e.kind === "context"));
    await say("usage:none");
    await until(() => used() === null);
    await say("usage:5");
    await until(() => used()?.usedTokens === 5);
    await mgr.setModel("j2", "m2"); // 次の起動から効く。動いている子の run は、まだ前のモデル
    assert.equal(used(), null);
    await say("usage:777");
    await until(() => (conv()?.hub.page("j2", { latest: true }, 200).events ?? []).filter((e) => e.kind === "turn_end").length === 4);
    await say("say:end"); // この run が済む時には、前の run の知らせは届いている（行の順）
    await until(() => (conv()?.hub.page("j2", { latest: true }, 200).events ?? []).filter((e) => e.kind === "turn_end").length === 5);
    assert.equal(used(), null, "前のモデルで始めた run の値は出さない");
  } finally {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  }
});
