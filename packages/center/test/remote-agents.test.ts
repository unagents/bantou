// AP43-1: リモートの Server で動かすエージェントとモデル。保存（sessions の remoteAgents）・起動の直前の照合・止めた時に 0 通・選択なしは今と同じ・ローカルと互いに影響しない。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { MESSENGER_PROTOCOL, type ServerInfoReply, type WorkerCapabilities } from "@agent-hand/bantou-protocol";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteAgents, RemoteAgentRefusal } from "../src/remote-agents.js";
import { type RemoteRecord } from "../src/remotes.js";
import { createStartedRemotes as createRemoteManager } from "./helpers/started-manager.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createServerLink, type LaunchInput, type LinkClient, type LinkClock, type LinkInbound, type LinkPeer, type ServerCapabilityEntry, type ServerLink } from "../src/server-link.js";
import { registerSessionTools } from "../src/tools.js";
import { createWorkerTracker } from "../src/worker-ws.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const WS = "ws://10.0.0.5:7910/ws/worker?token=tok";
const CAPS: WorkerCapabilities = {
  launchSchemaVersion: 1,
  agents: [
    { pluginId: "claude", models: [{ modelId: "opus", label: "Opus" }, { modelId: "sonnet", label: "Sonnet" }], defaultModelId: "opus" },
    { pluginId: "codex", models: [{ modelId: "gpt-x", label: "GPT X" }] },
  ],
};
const OLD: ServerInfoReply = { protocol: "bantou", callType: "status", order: "server-info", version: "2.4.0" } as ServerInfoReply; // 2.4.0 の fixture: 能力の通知が無い
const withCaps = (caps: WorkerCapabilities, version = "2.5.0"): ServerInfoReply => ({ ...OLD, version, workerCapabilities: caps });

/** server ごとに今の答えを持つ合成の Server。answers[server] が undefined = 答えが無い（不達）。 */
function fakeLink() {
  const answers: Record<string, ServerInfoReply | undefined> = {};
  const launches: Array<{ server: string; arg: LaunchInput }> = [];
  let infoCalls = 0;
  const link = {
    launch: async (server: string, arg: LaunchInput) => void launches.push({ server, arg }),
    freshServerInfo: async (server: string) => {
      infoCalls++;
      const info = answers[server];
      return info ? { ok: true, peerId: `id-${server}`, info } : { ok: false, why: "答えが無い" };
    },
    peerOf: async (server: string) => ({ ok: true, peerId: `id-${server}` }),
    targetOf: async (server: string) => ({ ok: true, name: server, peerId: `id-${server}` }),
    listCapabilities: async (o?: { servers?: string[] }) => ({
      brokerError: null,
      servers: (o?.servers ?? Object.keys(answers)).map((name): ServerCapabilityEntry => {
        const a = answers[name];
        const caps = a?.workerCapabilities;
        return !a ? { name, connected: false, state: "unknown", version: null, capabilities: null } : caps ? { name, connected: true, state: "known", version: a.version, capabilities: caps } : { name, connected: true, state: "unsupported", version: a.version, capabilities: null };
      }),
    }),
    connected: () => true,
    onCenterInfoRequest: () => {},
  } as unknown as ServerLink;
  return { link, answers, launches, infoCalls: () => infoCalls };
}

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const agentConfig = new Map<string, Record<string, unknown> | undefined>();
  const sup = {
    add: (p: ProjectConfig, o?: { agentConfig?: Record<string, unknown> }) => {
      agentConfig.set(p.name, o?.agentConfig);
      map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus);
    },
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => ({ ...map.get(n)!, state: "connected" }),
    stop: async (n: string) => ({ ...map.get(n)!, state: "stopped" }),
    setAgentConfig: (n: string, c: Record<string, unknown> | undefined) => void agentConfig.set(n, c),
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, agentConfig };
}

let dir: string;
let config: Config;
/** remotes.json の代わり（同じ test の中で setup をやり直しても残る）。 */
let recs: RemoteRecord[] = [];
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
beforeEach(async () => {
  recs = [];
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-remote-agents-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

function setup(workerArgs?: () => string[] | undefined, realLink?: ServerLink, v2?: { catalog?: () => import("../src/remote-agents.js").AdoptedCatalog | undefined; newRequestId?: () => string }) {
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const events: string[] = [];
  const logs: string[] = [];
  const log = (m: string): void => void logs.push(m);
  const sessions = createSessionManager({ config, supervisor: fs.sup, store, centerStore, log, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, events: { publish: (e: { reason: string; name: string }) => void events.push(`${e.reason}:${e.name}`) } } as unknown as Parameters<typeof createSessionManager>[0]);
  mgrs.push(sessions);
  const fl = { ...fakeLink(), ...(realLink ? { link: realLink } : {}) };
  const settled: string[] = [];
  const remoteAgents = createRemoteAgents({ link: fl.link, sessions, onSettled: (n) => settled.push(n) });
  const time = { now: 1 };
  const tracker = createWorkerTracker({ now: () => time.now, silentMs: 60_000 });
  const replies: unknown[] = [];
  const remotes = createRemoteManager({
    link: fl.link,
    store: { load: async () => recs, save: async (items: RemoteRecord[]) => void (recs = items) },
    log,
    tracker,
    memoryEvents: { task: () => {}, reply: (owner, e) => void replies.push([owner, e]) },
    wsUrl: () => WS,
    ...(workerArgs ? { workerArgs } : {}),
    agentSelections: (o) => sessions.remoteAgentRecordOf(o),
    serversOf: (o) => sessions.serversOf(o),
    summaryCheckMs: 0,
    ...(v2?.catalog ? { catalog: v2.catalog } : {}),
    ...(v2?.newRequestId ? { newRequestId: v2.newRequestId } : {}),
  });
  return { ...fl, ...fs, sessions, remoteAgents, remotes, events, settled, managerLogs: logs, replies, tracker, time };
}

const refused = async (p: Promise<unknown>, kind: string): Promise<void> => {
  await assert.rejects(p, (e: unknown) => e instanceof RemoteAgentRefusal && e.kind === kind && e.message.startsWith(`[${kind}]`));
};

test("保存: 今の能力で照らし、使えれば保存して event を出す。再起動（読み直し）後も残り、旧い読み手が壊れない任意の項目", async () => {
  const a = setup();
  a.answers.s1 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  const st = await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  assert.deepEqual(st.map((x) => [x.server, x.pluginId, x.modelId, x.state, x.message]), [["s1", "claude", "sonnet", "usable", null]]);
  assert.ok(a.events.includes("updated:p1"));
  const saved = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(saved.find((s) => s.name === "p1")?.remoteAgents, [{ server: "s1", pluginId: "claude", modelId: "sonnet" }]);
  const b = setup();
  await b.sessions.restore();
  assert.deepEqual(b.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "claude", modelId: "sonnet" }]);
  // 1 つの server に 1 つまで（置き換え）
  await a.remoteAgents.save("p1", "s1", "codex", "gpt-x");
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "codex", modelId: "gpt-x" }]);
});

test("保存を断る: 不達・非対応（2.4.0）・知らない plugin / model・自由な文字。保存されない", async () => {
  const a = setup();
  await a.sessions.create({ name: "p1" });
  a.answers.up = withCaps(CAPS);
  a.answers.old = OLD;
  a.answers.gone = undefined;
  await refused(a.remoteAgents.save("p1", "gone", "claude", "opus"), "unreachable");
  await refused(a.remoteAgents.save("p1", "old", "claude", "opus"), "unsupported-server");
  await refused(a.remoteAgents.save("p1", "up", "gemini", "opus"), "unknown-plugin");
  await refused(a.remoteAgents.save("p1", "up", "claude", "haiku"), "unknown-model");
  await assert.rejects(a.remoteAgents.save("p1", "up", "claude", "opus; rm -rf /"), /modelId が不正/);
  await assert.rejects(a.remoteAgents.save("p1", "up", "Bad Plugin", "opus"), /pluginId が不正/);
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), []);
});

test("起動の直前: 選択が在り使えれば agentSelection を付け、model と workerArgs は付けない", async () => {
  const a = setup(() => ["--verbose"]);
  a.answers.s1 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  const before = a.infoCalls();
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.equal(a.infoCalls(), before + 1, "起動の直前に server-info を新しく聞く");
  assert.deepEqual(a.launches, [{ server: "s1", arg: { parentId: "p1-cap", prompt: "go", ws: WS, agentSelection: { version: 1, pluginId: "claude", modelId: "sonnet" } } }]);
});

test("起動の直前に止める: 不達・非対応・model が消えた・plugin が消えた → 0 通。別 server / Claude に替えない", async () => {
  const a = setup();
  a.answers.s1 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  // 起動の直前に model が消える
  a.answers.s1 = withCaps({ ...CAPS, agents: [{ pluginId: "claude", models: [{ modelId: "opus", label: "Opus" }] }, CAPS.agents[1]!] });
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unknown-model");
  a.answers.s1 = withCaps({ ...CAPS, agents: [CAPS.agents[1]!] });
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unknown-plugin");
  // 途中で切れる（答えが無い）
  a.answers.s1 = undefined;
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unreachable");
  // 再起動で旧い版（能力の通知が無い）になった
  a.answers.s1 = OLD;
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unsupported-server");
  assert.equal(a.launches.length, 0, "止めた時の依頼は 0 通");
  // 再起動で能力が替わって戻れば、また使える
  a.answers.s1 = withCaps(CAPS, "2.5.1");
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.equal(a.launches.length, 1);
});

test("model の引数が付いていたら、選択が在る時は理由つきで断る（0 通）。選択が無ければ今までどおり model を送る", async () => {
  const a = setup();
  a.answers.s1 = withCaps(CAPS);
  a.answers.s2 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "opus");
  await refused(a.remotes.send({ owner: "p1", server: "s1", model: "opus", prompt: "go" }), "model-conflict");
  assert.equal(a.launches.length, 0);
  await a.remotes.send({ owner: "p1", server: "s2", model: "opus", prompt: "go" });
  assert.deepEqual(a.launches[0]!.arg, { parentId: "p1-cap", model: "opus", prompt: "go", ws: WS });
});

test("選択なし: 依頼の中身は今と同じ（agentSelection の項目が無い。workerArgs はそのまま）。能力も聞かない", async () => {
  const a = setup(() => ["--verbose"]);
  await a.sessions.create({ name: "p1" });
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launches[0]!.arg, { parentId: "p1-cap", prompt: "go", ws: WS, workerArgs: ["--verbose"] });
  assert.equal(a.infoCalls(), 0);
});

test("2 つの session × 2 つの server: 選択は session × server ごとで、互いに影響しない。消せる", async () => {
  const a = setup();
  a.answers.s1 = withCaps(CAPS);
  a.answers.s2 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  await a.sessions.create({ name: "p2" });
  await a.remoteAgents.save("p1", "s1", "claude", "opus");
  await a.remoteAgents.save("p1", "s2", "codex", "gpt-x");
  await a.remoteAgents.save("p2", "s1", "claude", "sonnet");
  await a.remotes.send({ owner: "p1", server: "s2", prompt: "x" });
  await a.remotes.send({ owner: "p2", server: "s1", prompt: "y" });
  await a.remotes.send({ owner: "p2", server: "s2", prompt: "z" });
  const sel = (i: number) => a.launches[i]!.arg.agentSelection;
  assert.deepEqual(sel(0), { version: 1, pluginId: "codex", modelId: "gpt-x" });
  assert.deepEqual(sel(1), { version: 1, pluginId: "claude", modelId: "sonnet" });
  assert.equal(sel(2), undefined, "p2 × s2 に選択は無い");
  const left = await a.remoteAgents.remove("p1", "s1");
  assert.deepEqual(left.map((x) => x.server), ["s2"]);
  assert.deepEqual(a.sessions.remoteAgentsOf("p2").map((x) => x.server), ["s1"]);
});

test("表示の状態: 使える / 不達 / 非対応 / 知らない plugin / 知らない model を server ごとに出す", async () => {
  const a = setup();
  await a.sessions.create({ name: "p1" });
  for (const s of ["u", "n", "o", "p", "m"]) a.answers[s] = withCaps(CAPS);
  for (const [s, pl, m] of [["u", "claude", "opus"], ["n", "claude", "opus"], ["o", "claude", "opus"], ["p", "claude", "opus"], ["m", "claude", "opus"]] as const) await a.remoteAgents.save("p1", s, pl, m);
  a.answers.n = undefined;
  a.answers.o = OLD;
  a.answers.p = withCaps({ ...CAPS, agents: [CAPS.agents[1]!] });
  a.answers.m = withCaps({ ...CAPS, agents: [{ pluginId: "claude", models: [{ modelId: "sonnet", label: "S" }] }] });
  const st = Object.fromEntries((await a.remoteAgents.statuses("p1")).map((x) => [x.server, x.state]));
  assert.deepEqual(st, { u: "usable", n: "unreachable", o: "unsupported-server", p: "unknown-plugin", m: "unknown-model" });
});

test("ローカルの設定と互いに影響しない（model・agentConfig を変えても remoteAgents は不変、逆も同じ）", async () => {
  const a = setup();
  a.answers.s1 = withCaps(CAPS);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.sessions.setModel("p1", "opus");
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "claude", modelId: "sonnet" }]);
  assert.deepEqual(a.agentConfig.get("p1"), { model: "opus" });
  await a.remoteAgents.remove("p1", "s1");
  assert.deepEqual(a.agentConfig.get("p1"), { model: "opus" }, "リモートの選択を消してもローカルの model は変わらない");
  assert.equal(a.sessions.list().find((s) => s.name === "p1")?.model, "opus");
});

// ---- 本物の server-link を通す（server-info の本文 → 控え → 照合 → 送る本文） ----

/** 本物の server-link と、server-info に決めた本文で答える偽の broker client。caps[server] = workerCapabilities の生の値（undefined = 項目なし）。 */
async function wired(caps: Record<string, unknown>, version = "2.5.0") {
  const sent: Array<{ to: string; body: Record<string, unknown> }> = [];
  let handler: (m: LinkInbound) => void = () => {};
  const client = {
    peer: { id: "center" },
    connect: async () => {},
    close: async () => {},
    listPeers: async (): Promise<LinkPeer[]> => Object.keys(caps).map((name) => ({ id: `id-${name}`, name, hostname: "h", protocols: [{ name: "bantou", version }] })),
    onMessage: (h: (m: LinkInbound) => void) => ((handler = h), () => {}),
    send: async (to: string, text: string) => {
      const body = JSON.parse(text) as Record<string, unknown>;
      sent.push({ to, body });
      const name = to.replace(/^id-/, "");
      if (body.order === "server-info") setTimeout(() => handler({ from_id: to, from_name: name, text: JSON.stringify({ ...OLD, version, ...(caps[name] !== undefined ? { workerCapabilities: caps[name] } : {}) }) }), 0);
      return {};
    },
  } as unknown as LinkClient;
  const logs: string[] = [];
  const link = createServerLink({ name: "bantou-center-test", log: (m) => logs.push(m), clientFactory: () => client });
  await link.connect();
  return { ...setup(undefined, link), link, caps, logs, launched: () => sent.filter((s) => s.body.order === "launch") };
}

test("通知に知らない key（将来の版の項目）が在っても選択を保存・送信でき、知らない key は返り値にも画面にも出ない", async () => {
  const future = { ...CAPS, updatedAt: "SECRET-top", agents: CAPS.agents.map((x) => ({ ...x, label: "SECRET-agent", models: x.models.map((m) => ({ ...m, path: "SECRET-model" })) })) };
  const a = await wired({ s1: future });
  await a.sessions.create({ name: "p1" });
  const saved = await a.remoteAgents.save("p1", "s1", "codex", "gpt-x");
  assert.deepEqual(saved, [{ server: "s1", pluginId: "codex", modelId: "gpt-x", state: "usable", message: null }]);
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launched().map((l) => [l.to, l.body.agentSelection]), [["id-s1", { version: 1, pluginId: "codex", modelId: "gpt-x" }]]);
  const list = await a.remoteAgents.servers();
  assert.deepEqual(list.servers, [{ name: "s1", connected: true, state: "known", version: "2.5.0", capabilities: CAPS, message: null }]);
  const shown = await queryResolvers.remoteAgentServers!({}, {}, { services: { remoteAgents: a.remoteAgents } } as never, {} as never);
  for (const [what, v] of Object.entries({ list, shown, info: a.link.serverInfoOf("s1"), logs: a.logs })) assert.ok(!JSON.stringify(v).includes("SECRET"), what);
  assert.ok(JSON.stringify(shown).includes("gpt-x"));
  await a.link.close();
});

for (const [what, caps, words, not] of [
  ["通知なし（2.5.0 を名乗っていても）", undefined, /はエージェントの選択に対応していない/, /この Center では読めない/],
  ["知らない版の通知", { ...CAPS, launchSchemaVersion: 2 }, /この Center では読めない（Center の更新が要る事が在る）/, /対応していない/],
  ["既知の key の形が違う通知", { ...CAPS, agents: [{ pluginId: "claude", models: "opus" }] }, /この Center では読めない/, /対応していない/],
  ["null の通知", null, /この Center では読めない/, /対応していない/],
] as const) {
  test(`${what}: 理由の種類は unsupported-server、文は分かれる。保存せず、起動は 0 通`, async () => {
    const a = await wired({ s1: CAPS });
    await a.sessions.create({ name: "p1" });
    await a.remoteAgents.save("p1", "s1", "claude", "opus");
    a.caps.s1 = caps;
    const check = (e: unknown): boolean => e instanceof RemoteAgentRefusal && e.kind === "unsupported-server" && e.message.startsWith("[unsupported-server]") && words.test(e.message) && !not.test(e.message);
    await assert.rejects(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), check);
    await assert.rejects(a.remoteAgents.save("p1", "s1", "codex", "gpt-x"), check);
    assert.equal(a.launched().length, 0, "止めた時の依頼は 0 通");
    assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "claude", modelId: "opus" }], "前の保存は変わらない");
    const [st] = await a.remoteAgents.statuses("p1");
    assert.equal(st!.state, "unsupported-server");
    assert.match(st!.message!, words);
    const { servers } = await a.remoteAgents.servers();
    assert.deepEqual(servers.map((s) => [s.state, s.capabilities]), [["unsupported", null]], "GraphQL の state の値は増やさない");
    // 読める通知に戻れば、また送れる
    a.caps.s1 = CAPS;
    await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
    assert.equal(a.launched().length, 1);
    await a.link.close();
  });
}

// ---- 相手の入れ替わり・待つ間の変更・黙る Server（偽の broker の表と、差し替えた時計） ----

/** 進めた時だけ進む時計。 */
function fakeClock() {
  let t = 1_000_000;
  let timers: { at: number; fn: () => void }[] = [];
  const clock: LinkClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      const e = { at: t + ms, fn };
      timers.push(e);
      return e;
    },
    clearTimeout: (e) => void (timers = timers.filter((x) => x !== e)),
  };
  const advance = async (ms: number): Promise<void> => {
    t += ms;
    const due = timers.filter((x) => x.at <= t);
    timers = timers.filter((x) => x.at > t);
    for (const x of due) x.fn();
    await flush();
  };
  return { clock, advance };
}
/** 溜まった微小な続きと setImmediate を流す。 */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
/** 完了を条件に待つ（回数で打ち切らない。止まれば test の上限で落ちる）。実際の I/O（保存）を挟む依頼用。 */
const settle = async <T>(_what: string, p: Promise<T>): Promise<T> => p;
/** 条件が満ちるまで待つ。上限は本物の時計で数秒（遅い disk・混んだ CPU でも足りる。偽の時計は使わない）。過ぎたら待った物と今の状態を出して落とす。 */
const UNTIL_MS = 10_000;
const until = async (what: string, ok: () => boolean, state?: () => string): Promise<void> => {
  const start = Date.now();
  let turns = 0;
  while (!ok()) {
    if (Date.now() - start > UNTIL_MS) assert.fail(`待っても起きない: ${what}（実時間 ${Date.now() - start} ms・${turns} 回待った${state ? `・今の状態: ${state()}` : ""}）`);
    // 溜まった続きは setImmediate で流れる。本物の I/O を待つ間は CPU を占めないよう、時々 1 ms 休む。
    await new Promise((r) => (++turns % 100 === 0 ? setTimeout(r, 1) : setImmediate(r)));
  }
};
/** 時計を進めずに済む事（黙っている server を待っていない事）。 */
const now = async <T>(what: string, p: Promise<T>): Promise<T> => {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  await until(what, () => done, () => "答えがまだ来ていない");
  return p;
};

/** broker の表の 1 件（server の登録）。caps undefined = 能力の通知なし。mute = 答えない。 */
interface Reg {
  id: string;
  name: string;
  host?: string;
  at?: string;
  caps?: unknown;
  mute?: boolean;
}
async function scene(regs: Reg[], workerArgs?: () => string[] | undefined) {
  const broker = {
    regs,
    sent: [] as { to: string; body: Record<string, unknown> }[],
    /** 答えを渡した直後・launch の前の n 回目の一覧の時・launch が broker に着く直前に呼ぶ（入れ替わり・設定の変更を起こす）。 */
    afterAnswer: undefined as undefined | (() => unknown),
    onList: undefined as undefined | (() => unknown),
    beforeLaunch: undefined as undefined | (() => unknown),
    /** 立てると、一覧も送信もこの文で失敗する（broker に繋がらない）。 */
    down: undefined as undefined | string,
    /** client が broker にした事の順（一覧・送信の宛先と本文と meta）。 */
    trace: [] as unknown[],
    inbound: (_m: LinkInbound): void => {},
  };
  const answerOf = (r: Reg): LinkInbound => ({ from_id: r.id, from_name: r.name, text: JSON.stringify({ ...OLD, version: "2.5.0", ...(r.caps !== undefined ? { workerCapabilities: r.caps } : {}) }) });
  const client = {
    peer: { id: "center" },
    connect: async () => {},
    close: async () => {},
    listPeers: async (): Promise<LinkPeer[]> => {
      broker.trace.push("list");
      await broker.onList?.();
      if (broker.down !== undefined) throw new Error(broker.down);
      return broker.regs.map((r) => ({ id: r.id, name: r.name, hostname: r.host ?? "h", registered_at: r.at ?? "2026-12-21T00:00:00.000Z", protocols: [{ name: "bantou", version: "2.5.0" }] }));
    },
    onMessage: (h: (m: LinkInbound) => void) => ((broker.inbound = h), () => {}),
    send: async (to: string, text: string, delivery?: string, meta?: unknown) => {
      const body = JSON.parse(text) as Record<string, unknown>;
      broker.trace.push({ to, text, delivery, meta });
      if (body.order === "launch") broker.beforeLaunch?.();
      if (broker.down !== undefined) throw new Error(broker.down);
      const r = broker.regs.find((x) => x.id === to) ?? broker.regs.find((x) => x.name === to);
      if (!r) throw new Error(`Failed to send: Peer "${to}" not found (no id or name matches)`);
      broker.sent.push({ to: r.id, body });
      if (body.order === "server-info" && !r.mute) {
        setImmediate(() => {
          broker.inbound(answerOf(r));
          void broker.afterAnswer?.();
        });
      }
      return {};
    },
  } as unknown as LinkClient;
  const time = fakeClock();
  const linkLogs: string[] = [];
  const link = createServerLink({ name: "bantou-center-test", log: (m) => linkLogs.push(m), clientFactory: () => client, clock: time.clock });
  await link.connect();
  const asks = (id?: string): number => broker.sent.filter((s) => s.body.order === "server-info" && (id === undefined || s.to === id)).length;
  const launched = (): { to: string; sel: unknown }[] => broker.sent.filter((s) => s.body.order === "launch").map((s) => ({ to: s.to, sel: s.body.agentSelection }));
  return { ...setup(workerArgs, link), link, linkLogs, broker, answerOf, advance: time.advance, asks, launched };
}
const only = (modelId: string): unknown => ({ launchSchemaVersion: 1, agents: [{ pluginId: "claude", models: [{ modelId, label: modelId }] }] });
const LATER = "2026-12-21T00:05:00.000Z";

for (const [what, swap] of [
  ["前の登録が消えて、新しい登録が同じ名前で来た", (b: Reg[]) => [...b.filter((r) => r.id !== "old"), { id: "new", name: "s1", at: LATER }]],
  ["前の登録が表に残ったまま（心拍の失効の前）、新しい登録が同じ名前で来た", (b: Reg[]) => [...b, { id: "new", name: "s1", at: LATER }]],
  ["居なくなった（同じ名前は無い）", (b: Reg[]) => b.filter((r) => r.id !== "old")],
] as const) {
  test(`照らした後の入れ替わり: ${what} → 0 通で「不達」。もう一度送れば、新しい相手を照らし直す`, async () => {
    const a = await scene([{ id: "old", name: "s1", caps: CAPS }, { id: "x", name: "s2", caps: CAPS }]);
    await a.sessions.create({ name: "p1" });
    await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
    a.broker.afterAnswer = () => {
      a.broker.afterAnswer = undefined;
      a.broker.regs = swap(a.broker.regs) as Reg[];
    };
    await assert.rejects(now("起動の答え", a.remotes.send({ owner: "p1", server: "s1", prompt: "go" })), (e: Error) => {
      assert.deepEqual(a.launched(), [], "止めた時の依頼は 0 通（照らしていない相手・s2 にも送らない）");
      assert.match(e.message, /^\[unreachable\] /);
      return true;
    });
    assert.deepEqual(a.remotes.list({ owner: "p1" }), [], "控えも作らない");
    // 新しい相手は能力の通知が無い: 照らし直して断る（前の相手の答えで通さない）
    a.broker.regs = [{ id: "new", name: "s1", at: LATER }];
    await refused(now("2 回目", a.remotes.send({ owner: "p1", server: "s1", prompt: "go" })), "unsupported-server");
    assert.deepEqual(a.launched(), []);
    a.broker.regs = [{ id: "new", name: "s1", at: LATER, caps: CAPS }];
    await now("3 回目", a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }));
    assert.deepEqual(a.launched(), [{ to: "new", sel: { version: 1, pluginId: "claude", modelId: "sonnet" } }]);
    await a.link.close();
  });
}

test("照らした後の入れ替わり: 最後の一覧の後、送る瞬間に替わっても、照らした id だけに送るので新しい相手には届かない（0 通で「不達」）", async () => {
  const a = await scene([{ id: "old", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  a.broker.beforeLaunch = () => void (a.broker.regs = [{ id: "new", name: "s1", at: LATER }]);
  await assert.rejects(now("起動の答え", a.remotes.send({ owner: "p1", server: "s1", prompt: "go" })), /^RemoteAgentRefusal: \[unreachable\] .*もう一度送ってほしい$/);
  assert.deepEqual(a.launched(), []);
  await a.link.close();
});

test("答えは聞いた相手の id からだけ受ける: 同じ名前の古い登録の答えで、新しい相手を照らさない（起動・保存とも 0 通・保存なし）", async () => {
  const old: Reg = { id: "old", name: "s1", caps: CAPS };
  const a = await scene([old]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  // 新しい登録は答えず、古い登録の答えが遅れて届く
  a.broker.regs = [old, { id: "new", name: "s1", at: LATER, mute: true }];
  const run = async (p: Promise<unknown>): Promise<void> => {
    const before = a.asks("new");
    void p.catch(() => {});
    await until("新しい相手に聞く", () => a.asks("new") > before);
    a.broker.inbound(a.answerOf(old));
    await flush();
    await a.advance(5_000);
    await refused(now("答え", p), "unreachable");
    assert.deepEqual(a.launched(), []);
  };
  await run(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }));
  await run(a.remoteAgents.save("p1", "s1", "codex", "gpt-x"));
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "claude", modelId: "sonnet" }]);
  await a.link.close();
});

const CHANGES: [string, (a: Awaited<ReturnType<typeof scene>>) => Promise<unknown>][] = [
  ["選択を消す", (a) => a.sessions.setRemoteAgent("p1", "s1", null)],
  ["選択を替える", (a) => a.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" })],
  ["使う server の範囲から外す", (a) => a.sessions.updateSettings("p1", { servers: ["s2"] })],
  ["session を消す", (a) => a.sessions.delete("p1")],
];
for (const [what, change] of CHANGES) {
  for (const when of ["答えを待つ間", "答えの後、相手を確かめる間"] as const) {
    test(`待つ間の変更: ${when}に${what} → 0 通で「設定が変わったので止めた」`, async () => {
      const a = await scene([{ id: "i1", name: "s1", caps: CAPS }, { id: "i2", name: "s2", caps: CAPS }]);
      await a.sessions.create({ name: "p1" });
      await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
      if (when === "答えを待つ間") a.broker.regs[0]!.mute = true;
      else {
        a.broker.afterAnswer = () => {
          a.broker.afterAnswer = undefined;
          a.broker.onList = async () => {
            a.broker.onList = undefined;
            await change(a);
          };
        };
      }
      const before = a.asks("i1");
      const p = a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
      void p.catch(() => {});
      await until("server-info を聞く", () => a.asks("i1") > before);
      if (when === "答えを待つ間") {
        await change(a);
        a.broker.inbound(a.answerOf(a.broker.regs[0]!));
      }
      await assert.rejects(now("起動の答え", p), (e: Error) => {
        assert.deepEqual(a.launched(), [], "止めた時の依頼は 0 通");
        assert.match(e.message, /^\[settings-changed\] .*設定.*変わったので止めた。もう一度送ってほしい$/);
        return true;
      });
      assert.deepEqual(a.launched(), []);
      await a.link.close();
    });
  }
}

test("待つ間に選択を替えた後、もう一度送れば新しい選択で送る。保存の答えを待つ間に範囲から外せば、保存しない", async () => {
  const a = await scene([{ id: "i1", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  a.broker.afterAnswer = () => {
    a.broker.afterAnswer = undefined;
    return a.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  };
  a.broker.onList = flush;
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "settings-changed");
  assert.deepEqual(a.launched(), []);
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launched(), [{ to: "i1", sel: { version: 1, pluginId: "codex", modelId: "gpt-x" } }]);
  a.broker.onList = undefined;
  a.broker.regs[0]!.mute = true;
  const before = a.asks();
  const p = a.remoteAgents.save("p1", "s1", "claude", "opus");
  void p.catch(() => {});
  await until("聞く", () => a.asks() > before);
  await a.sessions.updateSettings("p1", { servers: [] });
  a.broker.inbound(a.answerOf(a.broker.regs[0]!));
  await refused(now("保存の答え", p), "out-of-scope");
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "codex", modelId: "gpt-x" }]);
  await a.link.close();
});

test("黙る Server: 5 session × 3 server の表示は、選択の在る server にだけ 1 通ずつ聞く。黙る server の無い session は待たず、在る session も約 2 秒で「確かめ中」を先に返し、済めば知らせて「不達」になる", async () => {
  const a = await scene([{ id: "ia", name: "a", caps: CAPS }, { id: "ib", name: "b", caps: CAPS }, { id: "im", name: "m", caps: CAPS }]);
  const names = ["p1", "p2", "p3", "p4", "p5"];
  for (const n of names) {
    await a.sessions.create({ name: n });
    await a.remoteAgents.save(n, "a", "claude", "opus");
  }
  await a.remoteAgents.save("p5", "m", "claude", "opus");
  await a.advance(60_000);
  a.broker.sent.length = 0;
  a.broker.regs[2]!.mute = true;
  const all = names.map((n) => a.remoteAgents.statuses(n));
  await until("全部が聞く", () => a.asks("im") >= 1);
  await flush();
  for (const n of [0, 1, 2, 3]) assert.deepEqual((await now(`${names[n]} の表示`, all[n]!)).map((s) => [s.server, s.state]), [["a", "usable"]]);
  assert.deepEqual([a.asks("ia"), a.asks("ib"), a.asks("im")], [1, 0, 1], "聞いた数（選択の無い b には聞かない）");
  // 無関係な session の保存は、黙る server を待たない
  await now("p1 の保存", a.remoteAgents.save("p1", "b", "claude", "opus"));
  await a.advance(2_000);
  const p5 = await now("p5 の表示", all[4]!);
  assert.deepEqual(p5.map((s) => [s.server, s.state]), [["a", "usable"], ["m", "checking"]]);
  assert.match(p5[1]!.message!, /聞いている途中/);
  assert.deepEqual(a.settled, []);
  await a.advance(3_000);
  assert.deepEqual(a.settled, ["p5"], "済んだら 1 回知らせる");
  const after = await now("知らせの後の表示", a.remoteAgents.statuses("p5"));
  assert.deepEqual(after.map((s) => [s.server, s.state]), [["a", "usable"], ["m", "unreachable"]]);
  assert.match(after[1]!.message!, /5 秒の内に無い/);
  assert.equal(a.asks("im"), 1, "済んだ答えは、少しの間は聞き直さない");
  // 後でもう一度開く: 答えない相手は「不達」のまま（確かめ中に戻さない）。戻っていれば「使える」
  await a.advance(60_000);
  const again = a.remoteAgents.statuses("p5");
  await until("聞き直す", () => a.asks("im") === 2);
  await flush();
  await a.advance(2_000);
  assert.deepEqual((await now("2 回目の表示", again)).map((s) => s.state), ["usable", "unreachable"]);
  a.broker.inbound(a.answerOf(a.broker.regs[2]!));
  await flush();
  assert.deepEqual(a.settled, ["p5", "p5"], "答えが戻ったら知らせる");
  assert.deepEqual((await now("戻った後の表示", a.remoteAgents.statuses("p5"))).map((s) => s.state), ["usable", "usable"]);
  // server の一覧も、黙る server を待たずに先に返す
  await a.advance(60_000);
  const list = a.remoteAgents.servers();
  await until("一覧が聞く", () => a.asks("im") === 3);
  await flush();
  await a.advance(2_000);
  assert.deepEqual((await now("一覧", list)).servers.map((s) => [s.name, s.state]), [["a", "known"], ["b", "known"], ["m", "checking"]]);
  assert.deepEqual(a.launched(), []);
  await a.link.close();
});

test("起動の直前の照合は、表示の為の答え・途中の問いを使わず、必ずその時に聞く。能力が変わっていれば 0 通", async () => {
  const a = await scene([{ id: "i1", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  assert.equal((await a.remoteAgents.statuses("p1"))[0]!.state, "usable");
  a.broker.regs[0]!.caps = only("opus");
  const before = a.asks();
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unknown-model");
  assert.equal(a.asks(), before + 1);
  assert.equal((await a.remoteAgents.statuses("p1"))[0]!.state, "unknown-model", "起動が聞いた新しい答えは、表示にも出る");
  assert.equal(a.asks(), before + 1);
  // 表示の問いの途中でも、起動は自分で聞く
  await a.advance(60_000);
  a.broker.regs[0]!.mute = true;
  const shown = a.remoteAgents.statuses("p1");
  await until("表示が聞く", () => a.asks() === before + 2);
  const p = a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  void p.catch(() => {});
  await until("起動も聞く", () => a.asks() === before + 3);
  await a.advance(5_000);
  await refused(now("起動の答え", p), "unreachable");
  await now("表示", shown);
  assert.deepEqual(a.launched(), []);
  await a.link.close();
});

test("範囲の外の server に残った選択は out-of-scope（聞かない。文つき）。起動は 0 通、範囲に戻せば使える", async () => {
  const a = await scene([{ id: "i1", name: "s1", caps: CAPS }, { id: "i2", name: "s2", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "opus");
  await a.remoteAgents.save("p1", "s2", "claude", "opus");
  await a.advance(60_000);
  a.broker.sent.length = 0;
  await a.sessions.updateSettings("p1", { servers: ["s2"] });
  const st = await a.remoteAgents.statuses("p1");
  assert.deepEqual(st.map((s) => [s.server, s.state]), [["s1", "out-of-scope"], ["s2", "usable"]]);
  assert.match(st[0]!.message!, /server「s1」は、この session の「使う server」の範囲.*の外に在る/);
  assert.equal(a.asks("i1"), 0);
  await assert.rejects(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), /servers に無い/);
  assert.deepEqual(a.launched(), []);
  await a.sessions.updateSettings("p1", { servers: null });
  assert.deepEqual((await a.remoteAgents.statuses("p1")).map((s) => s.state), ["usable", "usable"]);
  await a.link.close();
});

test("別の host に同じ名前が 2 つ: 断りの文は本当の訳（host の名前）。server-info も launch も 0 通", async () => {
  const a = await scene([{ id: "i1", name: "s1", host: "h1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "opus");
  a.broker.regs.push({ id: "i2", name: "s1", host: "h2", caps: CAPS, at: LATER });
  a.broker.sent.length = 0;
  const real = (e: unknown): boolean => e instanceof RemoteAgentRefusal && e.kind === "unreachable" && /別の host に複数在る.*host=h1, h2/.test(e.message) && !/答えが.*無い/.test(e.message);
  await assert.rejects(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), real);
  await assert.rejects(a.remoteAgents.save("p1", "s1", "claude", "sonnet"), real);
  const [st] = await a.remoteAgents.statuses("p1");
  assert.equal(st!.state, "unreachable");
  assert.match(st!.message!, /別の host に複数在る.*host=h1, h2/);
  assert.deepEqual(a.broker.sent, []);
  await a.link.close();
});

test("使ったエージェントとモデルの id を、起動の log と remote_list に出す。読み直しても残り、選択なしの起動で消える", async () => {
  const a = await scene([{ id: "i1", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  const ids = (r: typeof a.remotes): unknown => r.list({ owner: "p1" }).map((x) => [x.server, x.model, x.pluginId, x.modelId]);
  assert.deepEqual(ids(a.remotes), [["s1", undefined, "claude", "sonnet"]]);
  assert.ok(a.managerLogs.some((l) => /^remote launch: .*server=s1.* agent=claude\/sonnet$/.test(l)), "log");
  recs = structuredClone(recs);
  const b = setup();
  await b.remotes.restore();
  assert.deepEqual(ids(b.remotes), [["s1", undefined, "claude", "sonnet"]]);
  await a.remoteAgents.remove("p1", "s1");
  await a.remotes.send({ owner: "p1", server: "s1", model: "opus", prompt: "go" });
  assert.deepEqual(ids(a.remotes), [["s1", "opus", undefined, undefined]]);
  assert.ok(!("pluginId" in recs[0]!) && !("modelId" in recs[0]!));
  await a.link.close();
});

test("server の一覧の message: 使えれば null。「選択に対応していない」と「この Center では読めない」（どちらも unsupported）と、分からない訳を分けて出す", async () => {
  const a = await scene([{ id: "ok", name: "ok", caps: CAPS }, { id: "none", name: "none" }, { id: "un", name: "un", caps: { ...CAPS, launchSchemaVersion: 2 } }, { id: "t1", name: "two", host: "h1" }, { id: "t2", name: "two", host: "h2" }]);
  const shown = (await queryResolvers.remoteAgentServers!({}, {}, { services: { remoteAgents: a.remoteAgents } } as never, {} as never)) as { servers: { name: string; state: string; message: string | null }[] };
  const by = Object.fromEntries(shown.servers.map((s) => [s.name, s]));
  assert.deepEqual([by.ok!.state, by.ok!.message], ["known", null]);
  assert.equal(by.none!.state, "unsupported");
  assert.match(String(by.none!.message), /エージェントの選択に対応していない/);
  assert.equal(by.un!.state, "unsupported");
  assert.match(String(by.un!.message), /この Center では読めない/);
  assert.equal(by.two!.state, "unknown");
  assert.match(String(by.two!.message), /別の host に複数在る/);
  await a.link.close();
});

// ---- server の指し方（名前・登録の id）と、読めない記録（D74・D75） ----

const SEL = (modelId = "sonnet"): Record<string, unknown> => ({ version: 1, pluginId: "claude", modelId });
const S1 = { server: "s1", pluginId: "claude", modelId: "sonnet" };
const S2 = { server: "s2", pluginId: "codex", modelId: "gpt-x" };
const NONE = Symbol("remoteAgents の key が無い");
/** 記録を手で書いた session p1（眠ったまま = process を起こさない）と、2 つの server（s1 = 登録 i1、s2 = 登録 i2）。 */
async function recorded(remoteAgents: unknown, regs: Reg[] = [{ id: "i1", name: "s1", caps: CAPS }, { id: "i2", name: "s2", caps: CAPS }], workerArgs?: () => string[] | undefined) {
  const rec = { name: "p1", path: join(dir, "ws", "p1"), permissionMode: "auto", conversation: true, sleeping: true, createdAt: "2026-12-21T00:00:00.000Z", ...(remoteAgents === NONE ? {} : { remoteAgents }) };
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec]));
  const a = await scene(regs, workerArgs);
  await a.sessions.restore();
  const onDisk = async (): Promise<unknown> => (JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[]).find((s) => s.name === "p1")?.remoteAgents;
  /** 1 回送った結果: 断りの種類（選択の断りでない error は "error"）か、届いた launch。 */
  /** 直近の go が "error" で終わった時の文（assert の message に出す。断りの種類でない error の中身を見失わない）。 */
  let lastError = "";
  /** wait 既定 = now（時計を進めずに済む事を見る。回数で打ち切る）。保存などの実際の I/O を待つ依頼は、完了を条件に待つ物（settle）を渡す。 */
  const go = async (server: string, wait: typeof now = now): Promise<unknown> => {
    const before = a.launched().length;
    lastError = "";
    const why = await wait(`${server} への起動の答え`, a.remotes.send({ owner: "p1", server, prompt: "go" })).then(
      () => null,
      (e: unknown) => {
        if (e instanceof RemoteAgentRefusal) return e.kind;
        lastError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        return "error";
      },
    );
    const got = a.launched().slice(before);
    assert.ok(why === null || got.length === 0, `断った時は 0 通: ${server} ${String(why)} ${JSON.stringify(got)}`);
    return why ?? got.map((l) => [l.to, (l.sel as { modelId?: string } | undefined)?.modelId ?? "選択なし"]);
  };
  return { ...a, onDisk, go, lastError: () => lastError };
}

// 行 = session の記録、列 = server の指し方（s1・s2 = 登録の名前、i1・i2 = 登録の id、s9 = 表に居ない名前）
const POINTS = ["s1", "i1", "s2", "i2", "s9"] as const;
const plain = { s1: [["i1", "選択なし"]], i1: [["i1", "選択なし"]], s2: [["i2", "選択なし"]], i2: [["i2", "選択なし"]] };
const blocked = { s1: "unreadable", i1: "unreadable", s2: "unreadable", i2: "unreadable", s9: "unreadable" };
const s1Only = { s1: "unreadable", i1: "unreadable", s2: [["i2", "gpt-x"]], i2: [["i2", "gpt-x"]], s9: "unreachable" };
const TABLE: [string, unknown, Record<(typeof POINTS)[number], unknown>][] = [
  ["key が無い", NONE, { ...plain, s9: "error" }],
  ["空の配列", [], { ...plain, s9: "error" }],
  ["s1 の選択だけ", [S1], { ...plain, s1: [["i1", "sonnet"]], i1: [["i1", "sonnet"]], s9: "unreachable" }],
  ["s2 の選択だけ", [S2], { ...plain, s2: [["i2", "gpt-x"]], i2: [["i2", "gpt-x"]], s9: "unreachable" }],
  ["両方の選択", [S1, S2], { s1: [["i1", "sonnet"]], i1: [["i1", "sonnet"]], s2: [["i2", "gpt-x"]], i2: [["i2", "gpt-x"]], s9: "unreachable" }],
  ["居ない s9 の選択だけ", [{ ...S1, server: "s9" }], { ...plain, s9: "unreachable" }],
  ["s1 の pluginId が無い", [{ server: "s1" }, S2], s1Only],
  ["s1 の pluginId・modelId の形が違う", [{ server: "s1", pluginId: 5, modelId: ["x"] }, S2], s1Only],
  ["s1 の項目が 2 つ", [S1, S2, { ...S1, modelId: "opus" }], s1Only],
  ["s1 の同じ項目が 2 つ", [S1, S1, S2], s1Only],
  ["s1 の項目が 2 つ（片方は読めない）", [S1, { server: "s1" }, S2], s1Only],
  ["object", { s1: "claude" }, blocked],
  ["選択 1 つの形の object（配列でない）", S1, blocked],
  ["文字", "claude", blocked],
  ["null", null, blocked],
  ["数", 0, blocked],
  ["null の項目", [null, S1, S2], blocked],
  ["文字の項目", ["s1", S2], blocked],
  ["server が無い項目", [{ pluginId: "claude", modelId: "opus" }, S1, S2], blocked],
  ["server が文字でない項目", [{ ...S1, server: 3 }, S2], blocked],
  ["server が空の項目", [{ ...S1, server: "" }, S2], blocked],
  ["server に制御文字の在る項目", [{ ...S1, server: "s1\n" }, S2], blocked],
];
for (const [what, record, expected] of TABLE) {
  test(`記録 × server の指し方: ${what}`, async () => {
    const a = await recorded(record);
    const got: Record<string, unknown> = {};
    for (const p of POINTS) got[p] = await a.go(p);
    assert.deepEqual(got, expected);
    if (expected === blocked) assert.deepEqual(a.broker.sent, [], "session の全部を止める時は、server-info も送らない");
    assert.deepEqual(await a.onDisk(), record === NONE ? undefined : JSON.parse(JSON.stringify(record)), "起動では記録を書き換えない");
    await a.link.close();
  });
}

test("remote_send と remote_create: server に登録の id を渡しても、その名前の選択で起動する。控え・返り値は登録の名前", async () => {
  const a = await recorded([S1]);
  const tools: Record<string, (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
  registerSessionTools({ registerTool: (n: string, _d: unknown, h: never) => void (tools[n] = h) } as never, { remotes: a.remotes, owner: "p1" });
  for (const name of ["remote_send", "remote_create"]) {
    const r = await tools[name]!({ server: "i1", prompt: "go" });
    assert.deepEqual(a.launched().splice(-1), [{ to: "i1", sel: SEL() }], name);
    assert.deepEqual(JSON.parse(r.content[0]!.text), { remote_id: "p1-cap@s1", server: "s1", sent: true }, name);
    const ng = await tools[name]!({ server: "zz", prompt: "go" });
    assert.equal(ng.isError, true);
    assert.match(ng.content[0]!.text, /\[unreachable\] .*zz.*表に居ない.*今 登録されている server: s1（host=h）, s2（host=h）/);
  }
  assert.equal(a.launched().length, 2);
  assert.deepEqual(a.remotes.list({ owner: "p1" }).map((x) => [x.remote_id, x.server, x.pluginId, x.modelId]), [["p1-cap@s1", "s1", "claude", "sonnet"]]);
  await a.link.close();
});

test("選択を持つ session から選択の無い server への依頼は、選択の無い session の物と同じ（一覧 1 回・launch 1 通。宛先・本文・meta）", async () => {
  const traces: unknown[] = [];
  for (const record of [NONE, [S1]]) {
    const a = await recorded(record, undefined, () => ["--verbose"]);
    await a.remotes.send({ owner: "p1", server: "s2", model: "opus", prompt: "go" });
    traces.push(a.broker.trace);
    await a.link.close();
  }
  assert.equal((traces[0] as unknown[]).length, 2);
  assert.deepEqual(traces[1], traces[0]);
});

test("登録の id で指した時も、照らせなければ 0 通（非対応・知らない model・model の引数・範囲の外）", async () => {
  const a = await recorded([S1]);
  a.broker.regs[0]!.caps = undefined;
  assert.equal(await a.go("i1"), "unsupported-server");
  a.broker.regs[0]!.caps = only("opus");
  assert.equal(await a.go("i1"), "unknown-model");
  await refused(a.remotes.send({ owner: "p1", server: "i1", model: "opus", prompt: "go" }), "model-conflict");
  a.broker.regs[0]!.caps = CAPS;
  // id 自体が範囲に書いて在っても、その名前が範囲の外なら送らない
  await a.sessions.updateSettings("p1", { servers: ["i1", "s2"] });
  await assert.rejects(a.remotes.send({ owner: "p1", server: "i1", prompt: "go" }), /servers に無い: s1/);
  await a.sessions.updateSettings("p1", { servers: ["s1", "s2"] });
  await assert.rejects(a.remotes.send({ owner: "p1", server: "i1", prompt: "go" }), /servers に無い: i1/);
  assert.deepEqual(a.launched(), []);
  await a.link.close();
});

test("登録の id で指し、その名前の新しい登録が在る時は、名前が今指す相手を照らして、その相手だけに送る", async () => {
  const a = await recorded([S1], [{ id: "old", name: "s1", caps: CAPS }, { id: "new", name: "s1", caps: CAPS, at: LATER }]);
  assert.deepEqual(await a.go("old"), [["new", "sonnet"]]);
  a.broker.regs[1]!.caps = undefined;
  assert.equal(await a.go("old"), "unsupported-server");
  await a.link.close();
});

test("名前に直す間の変更: 選択を保存すればその選択を照らして送り、範囲から外せば 0 通。直せない時（broker に聞けない・別の host に同じ名前）も 0 通", async () => {
  const a = await recorded([S1]);
  a.broker.onList = async () => {
    a.broker.onList = undefined;
    await a.sessions.setRemoteAgent("p1", "s2", { pluginId: "codex", modelId: "gpt-x" });
  };
  assert.deepEqual(await a.go("i2", settle), [["i2", "gpt-x"]], `待つ間に保存した選択を見落とさない（error の文: ${a.lastError()}）`);
  await a.sessions.setRemoteAgent("p1", "s2", null);
  a.broker.onList = async () => {
    a.broker.onList = undefined;
    await a.sessions.updateSettings("p1", { servers: ["s1"] });
  };
  assert.equal(await a.go("s2", settle), "error");
  assert.match(a.lastError(), /servers に無い: s2/, "範囲から外した断り（待ちの打ち切りで error になった物ではない）");
  await a.sessions.updateSettings("p1", { servers: null });
  a.broker.onList = async () => {
    a.broker.onList = undefined;
    await a.sessions.updateSettings("p1", { servers: ["s1"] });
  };
  assert.equal(await a.go("i1", settle), "error", "渡された id が範囲の外になった（名前は範囲の中）");
  assert.match(a.lastError(), /servers に無い: i1/);
  await a.sessions.updateSettings("p1", { servers: null });
  a.broker.down = "connect ECONNREFUSED 127.0.0.1:7899";
  for (const p of ["i1", "s2", "i2"]) assert.equal(await a.go(p), "unreachable", p);
  a.broker.down = undefined;
  a.broker.regs.push({ id: "i3", name: "s2", host: "h2", caps: CAPS });
  for (const p of ["s2", "i2"]) assert.equal(await a.go(p), "unreachable", p);
  await a.link.close();
});

test("選択の無い session: 依頼の宛先・本文・meta・順・返り値・控え・error が、選択の仕組みを渡さない時と同じ（指し方・model・表の形・broker の失敗の全部の組）", async () => {
  const run = async (record: unknown, wired: boolean): Promise<unknown[]> => {
    const a = await recorded(record, undefined, () => ["--verbose"]);
    recs = [];
    const remotes = wired
      ? a.remotes
      : createRemoteManager({ link: a.link, store: { load: async () => recs, save: async (items: RemoteRecord[]) => void (recs = items) }, log: () => {}, tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }), wsUrl: () => WS, workerArgs: () => ["--verbose"], serversOf: (o) => a.sessions.serversOf(o), summaryCheckMs: 0 });
    const base = a.broker.regs;
    const out: unknown[] = [];
    for (const server of [...POINTS, "i3"]) {
      for (const model of [undefined, "opus"]) {
        for (const shape of ["普通", "同じ host に新しい登録", "別の host に同じ名前", "broker に繋がらない", "送る時だけ失敗"] as const) {
          a.broker.regs = [...base, ...(shape === "同じ host に新しい登録" ? [{ id: "i3", name: "s1", at: LATER }] : shape === "別の host に同じ名前" ? [{ id: "i3", name: "s1", host: "h2" }] : [])];
          a.broker.down = shape === "broker に繋がらない" ? "fetch failed" : undefined;
          a.broker.beforeLaunch = shape === "送る時だけ失敗" ? () => void (a.broker.down = "fetch failed") : undefined;
          a.broker.trace.length = 0;
          const r = await remotes.send({ owner: "p1", server, prompt: "go", ...(model ? { model } : {}) }).catch((e: Error) => `${e.name}: ${e.message}`);
          out.push({ server, model, shape, r, trace: structuredClone(a.broker.trace), recs: recs.map(({ createdAt: _at, ...x }) => x) });
        }
      }
    }
    await a.link.close();
    return out;
  };
  const today = await run(NONE, false);
  assert.equal(today.length, 60);
  assert.deepEqual(await run(NONE, true), today);
  assert.deepEqual(await run([], true), today);
  // 今の形そのもの（1 件を文字で固定する）
  assert.deepEqual(today.find((x) => (x as { server: string }).server === "i1"), {
    server: "i1",
    model: undefined,
    shape: "普通",
    r: { remote_id: "p1-cap@i1", server: "i1", sent: true },
    trace: ["list", { to: "i1", text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "p1-cap", prompt: "go", ws: WS, workerArgs: ["--verbose"] }), delivery: "pull", meta: { protocol: "bantou", version: MESSENGER_PROTOCOL.version } }],
    recs: [{ remote_id: "p1-cap@s1", session: "p1", server: "s1", serverName: "s1", model: "opus" }, { remote_id: "p1-cap@i1", session: "p1", server: "i1", serverName: "i1" }],
  });
});

for (const [what, record, plainOther] of [
  ["object", { s1: "claude" }, [[{ s1: "claude" }], S2]],
  ["null", null, [[null], S2]],
  ["server が無い項目と、ほかの server の選択", [{ pluginId: "claude", keep: 1 }, { ...S1, future: { x: 1 } }], [{ pluginId: "claude", keep: 1 }, { ...S1, future: { x: 1 } }, S2]],
] as const) {
  test(`どの server の物か読めない記録（${what}）: 別の server の保存では消えず、止まったまま。画面の行（server が空）を消せば直る`, async () => {
    const a = await recorded(record);
    const rows = await a.remoteAgents.statuses("p1");
    assert.deepEqual([rows[0]?.server, rows[0]?.pluginId, rows[0]?.modelId, rows[0]?.state], ["", "", "", "unreadable"]);
    assert.match(rows[0]!.message!, /どの server の物か読めない.*この行を消すと直る/);
    assert.equal(a.asks(), 0, "止めている間は、表示の為にも聞かない");
    const saved = await a.remoteAgents.save("p1", "s2", "codex", "gpt-x");
    assert.deepEqual(saved.map((r) => r.state), saved.map(() => "unreadable"), "送れない物を usable と見せない");
    assert.match(saved.at(-1)!.message!, /読めない記録が在るので、server「s2」にも送らない/);
    assert.deepEqual(await a.onDisk(), plainOther, "読めない項目と、ほかの項目の知らない key は、そのまま残る");
    assert.equal(await a.go("s2"), "unreadable");
    await assert.rejects(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), /^RemoteAgentRefusal: \[unreadable\] .*server の物か読めない.*送らない/);
    // ほかの server の選択を消しても、読めない項目は残る
    await a.remoteAgents.remove("p1", "s2");
    assert.equal(await a.go("s2"), "unreadable");
    const left = await a.remoteAgents.remove("p1", "");
    assert.deepEqual(left.map((r) => [r.server, r.state]), Array.isArray(record) ? [["s1", "usable"]] : []);
    assert.deepEqual(await a.go("s1"), [["i1", Array.isArray(record) ? "sonnet" : "選択なし"]]);
    await a.link.close();
  });
}

for (const [what, entries] of [
  ["pluginId の形が違う", [{ server: "s1", pluginId: 5, modelId: "opus" }]],
  ["同じ server の項目が 2 つ", [S1, { ...S1, modelId: "opus" }]],
] as const) {
  test(`server の名前は読める記録（${what}）: その server だけを止める。行は 1 つ。別の server の保存では消えず、その server を保存し直すか消せば直る`, async () => {
    const a = await recorded(entries);
    const [row, ...rest] = await a.remoteAgents.statuses("p1");
    assert.deepEqual([row!.server, row!.pluginId, row!.modelId, row!.state, rest.length], ["s1", "", "", "unreadable", 0]);
    assert.match(row!.message!, /server「s1」.*(読めない|2 つ以上在る).*選び直すか、消すと直る/);
    const saved = await a.remoteAgents.save("p1", "s2", "codex", "gpt-x");
    assert.deepEqual(saved.map((r) => [r.server, r.state]), [["s1", "unreadable"], ["s2", "usable"]]);
    assert.deepEqual(await a.onDisk(), [...entries, S2]);
    assert.deepEqual([await a.go("s1"), await a.go("s2")], ["unreadable", [["i2", "gpt-x"]]]);
    const fixed = await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
    assert.deepEqual(fixed.map((r) => [r.server, r.state]), [["s2", "usable"], ["s1", "usable"]]);
    assert.deepEqual(await a.onDisk(), [S2, S1], "保存し直すと 1 つになる");
    assert.deepEqual(await a.go("s1"), [["i1", "sonnet"]]);
    await a.link.close();
    const b = await recorded(entries);
    assert.deepEqual(await b.remoteAgents.remove("p1", "s1"), []);
    assert.equal(await b.onDisk(), undefined);
    assert.deepEqual(await b.go("s1"), [["i1", "選択なし"]]);
    await b.link.close();
  });
}

test("読めない記録は log に session ごとに 1 回だけ出す（中身は載せない）", async () => {
  const a = await recorded([{ server: "s1", pluginId: "SECRET x" }, null]);
  for (let i = 0; i < 3; i++) await a.go("s1");
  await a.remoteAgents.statuses("p1");
  assert.equal(a.managerLogs.filter((l) => /remote の agent の記録.*読めない/.test(l)).length, 1);
  assert.ok(!a.managerLogs.some((l) => l.includes("SECRET")));
  await a.link.close();
});

test("照らした相手の id だけに送る: 相手を確かめた後の一覧で、同じ名前の新しい登録（能力なし）に替わっていても、照らした相手に届く", async () => {
  const a = await scene([{ id: "old", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  let lists = 0;
  a.broker.onList = () => {
    // 1 = 聞く相手を決める、2 = 送る前に相手を確かめる。3 回目が在れば、名前から引き直している
    if (++lists === 3) a.broker.regs = [...a.broker.regs, { id: "new", name: "s1", at: LATER }];
  };
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launched(), [{ to: "old", sel: SEL() }], "照らしていない相手（new）には送らない");
  assert.equal(lists, 2);
  await a.link.close();
});

test("保存・消すの server の検査: 長すぎる・制御文字・空は断り、文と log に渡した文字をそのまま載せない。消す物が無ければ event も保存も無い", async () => {
  const a = await recorded([S1]);
  a.events.length = 0;
  const long = "x".repeat(100_000);
  const short = (e: unknown): boolean => e instanceof Error && e.message.length < 300 && !/[\x00-\x1f\x7f]/.test(e.message);
  for (const bad of [long, "s1\nfake log", "a\0b", "a\u0085b", "a\x7fb"]) {
    await assert.rejects(a.remoteAgents.remove("p1", bad), short, JSON.stringify(bad.slice(0, 20)));
    await assert.rejects(a.remoteAgents.save("p1", bad, "claude", "opus"), short, JSON.stringify(bad.slice(0, 20)));
    await assert.rejects(a.remoteAgents.remove(bad, "s1"), short, "session の名前も同じ");
    await assert.rejects(a.remoteAgents.save(bad, "s1", "claude", "opus"), short, "session の名前も同じ");
  }
  await assert.rejects(a.remoteAgents.save("p1", "", "claude", "opus"), /server が不正/);
  assert.equal(a.broker.sent.length, 0, "不正な server には聞かない");
  // 選択を持つ session の起動の断りも、長い文字をそのまま載せない
  await assert.rejects(a.remotes.send({ owner: "p1", server: long, prompt: "go" }), (e: unknown) => e instanceof RemoteAgentRefusal && e.message.length < 1_000);
  const before = await readFile(join(dir, "sessions.json"), "utf8");
  for (const nothing of ["s2", ""]) assert.deepEqual((await a.remoteAgents.remove("p1", nothing)).map((r) => r.server), ["s1"]);
  assert.deepEqual(a.events, [], "消す物が無い時は updated を出さない");
  assert.equal(await readFile(join(dir, "sessions.json"), "utf8"), before);
  for (const l of [...a.managerLogs, ...a.linkLogs]) assert.ok(l.length < 1_000 && !l.includes("\n"), l.slice(0, 80));
  await a.remoteAgents.remove("p1", "s1");
  assert.deepEqual(a.events, ["updated:p1"]);
  await a.link.close();
});

test("選択を持つ session の起動の時に broker が切れた: 生の文でなく、分かる短い文で断る。元の理由は log に", async () => {
  for (const raw of ["fetch failed", "connect ECONNREFUSED 127.0.0.1:7899", "request timeout after 5000ms"]) {
    for (const [server, at] of [["s1", "送る時"], ["s2", "送る時"], ["s1", "一覧"], ["s2", "一覧"]] as const) {
      const a = await recorded([S1]);
      if (at === "一覧") a.broker.down = raw;
      else a.broker.beforeLaunch = () => void (a.broker.down = raw);
      await assert.rejects(a.remotes.send({ owner: "p1", server, prompt: "go" }), (e: unknown) => {
        assert.ok(e instanceof RemoteAgentRefusal && e.kind === "unreachable", `${raw} ${server} ${at}: ${String(e)}`);
        assert.match(e.message, /broker（agent-messenger）に繋がらない/);
        assert.ok(!e.message.includes(raw), e.message);
        return true;
      });
      assert.ok([...a.managerLogs, ...a.linkLogs].some((l) => l.includes(raw)), `元の理由が log に無い: ${raw} ${server} ${at}`);
      assert.deepEqual(a.remotes.list({ owner: "p1" }), []);
      await a.link.close();
    }
  }
});

// ---- 控えを引く道具（remote_stop・worker_reply・remote_wait）の server の指し方（D79） ----

/** 起動した後の broker の表。 */
const AFTER = { "そのまま": (r: Reg[]) => r, "server が起動し直した（id が替わった）": (r: Reg[]) => r.map((x) => (x.id === "i1" ? { ...x, id: "n1" } : x)), "server が居ない": (r: Reg[]) => r.filter((x) => x.id !== "i1") };
type Stopped = { to: string[]; server: string; sent: boolean; forgotten: boolean; note: boolean; left: string[] } | "error";
const ok = (to: string, server: string, forgotten = true, left: string[] = []): Stopped => ({ to: [to], server, sent: true, forgotten, note: false, left });
const gone = (server: string): Stopped => ({ to: [], server, sent: false, forgotten: true, note: true, left: [] });
// 選択の有無・起動の指し方・止める指し方 → 表の 3 つの状態（AFTER の順）の結果
const STOPS: [string, unknown, "s1" | "i1", "s1" | "i1", [Stopped, Stopped, Stopped]][] = [
  ["選択なし", NONE, "s1", "s1", [ok("i1", "s1"), ok("n1", "s1"), gone("s1")]],
  ["選択なし", NONE, "s1", "i1", [ok("i1", "s1"), "error", "error"]],
  ["選択なし", NONE, "i1", "i1", [ok("i1", "i1"), gone("i1"), gone("i1")]],
  ["選択なし", NONE, "i1", "s1", [ok("i1", "s1", false, ["i1"]), ok("n1", "s1", false, ["i1"]), "error"]],
  ["s1 の選択", [S1], "s1", "s1", [ok("i1", "s1"), ok("n1", "s1"), gone("s1")]],
  ["s1 の選択", [S1], "s1", "i1", [ok("i1", "s1"), "error", "error"]],
  ["s1 の選択", [S1], "i1", "i1", [ok("i1", "s1"), ok("n1", "s1"), gone("s1")]],
  ["s1 の選択", [S1], "i1", "s1", [ok("i1", "s1"), ok("n1", "s1"), gone("s1")]],
];
for (const [what, record, launchAs, stopAs, expected] of STOPS) {
  test(`remote_stop: ${what}・${launchAs} で起動して ${stopAs} で止める（そのまま / 起動し直した / 居ない）`, async () => {
    const got: Stopped[] = [];
    for (const after of Object.values(AFTER)) {
      recs = [];
      const a = await recorded(record);
      await a.remotes.send({ owner: "p1", server: launchAs, prompt: "go" });
      assert.deepEqual(Object.keys(a.remotes.list()[0]!).filter((k) => /as$/i.test(k)), [], "一覧に内部の項目を出さない");
      // center を起こし直しても同じ（控えは file から読む）
      recs = structuredClone(recs);
      await a.remotes.restore();
      a.broker.regs = after(a.broker.regs);
      const r = await a.remotes.stop({ owner: "p1", server: stopAs }).catch((e: Error) => (assert.match(e.message, /表に居ない/), undefined));
      const to = a.broker.sent.filter((m) => m.body.order === "stop").map((m) => m.to);
      if (r) assert.equal(r.remote_id, `p1-cap@${r.server}`);
      got.push(r ? { to, server: r.server, sent: r.sent, forgotten: r.forgotten, note: r.note !== undefined, left: a.remotes.list().map((x) => x.server) } : "error");
      await a.link.close();
    }
    assert.deepEqual(got, expected);
  });
}

test("控えを引く道具: id で指しても名前の控えを引く。選択を持つ前に id で作った控えは、次の起動で名前の控え 1 つにまとまる", async () => {
  const a = await recorded(NONE);
  await a.remotes.send({ owner: "p1", server: "i1", prompt: "go" });
  assert.deepEqual(a.remotes.list().map((x) => x.remote_id), ["p1-cap@i1"]);
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.remotes.send({ owner: "p1", server: "i1", prompt: "go" });
  assert.deepEqual(a.remotes.list().map((x) => x.remote_id), ["p1-cap@s1"]);
  a.tracker.note("p1-cap");
  a.time.now += 120_000;
  for (const server of ["s1", "i1"]) {
    assert.equal((await a.remotes.wait({ owner: "p1", server, timeoutSec: 1 })).remote_id, "p1-cap@s1", `remote_wait ${server}`);
    assert.deepEqual(await a.remotes.reply({ owner: "p1", server, session_id: "w1", order: "approve" }), { server: "s1", session_id: "w1", order: "approve", sent: true }, `worker_reply ${server}`);
  }
  assert.deepEqual(a.replies, [0, 1].map(() => ["p1", { capId: "p1-cap@s1", workerId: "w1", text: "approve" }]));
  assert.deepEqual(a.broker.sent.filter((m) => m.body.callType === "reply").map((m) => m.to), ["i1", "i1"]);
  await assert.rejects(a.remotes.wait({ owner: "p1", server: "i2" }), /^Error: 待つ remote が無い$/);
  // 別の session が同じ id のまま作った控えは見ない（その控えも消さない）
  recs = [...structuredClone(recs), { remote_id: "q1-cap@i1", session: "q1", server: "i1", serverName: "i1", createdAt: "2026-12-21T00:00:00.000Z" }];
  await a.remotes.restore();
  assert.equal((await a.remotes.stop({ owner: "p1", server: "i1" })).forgotten, true);
  assert.deepEqual(a.remotes.list().map((x) => x.remote_id), ["q1-cap@i1"]);
  // 名前で起動した控えを、覚えの無い id で引く（表から直す）
  await a.remotes.send({ owner: "p1", server: "s2", prompt: "go" });
  a.tracker.note("p1-cap");
  a.time.now += 120_000;
  assert.equal((await a.remotes.wait({ owner: "p1", server: "i2", timeoutSec: 1 })).remote_id, "p1-cap@s2");
  await a.remotes.reply({ owner: "p1", server: "i2", session_id: "w2", order: "reject" });
  assert.deepEqual(a.replies.at(-1), ["p1", { capId: "p1-cap@s2", workerId: "w2", text: "reject" }]);
  await a.link.close();
});

// ---- 送る間に選択を保存した時（#43・#40）: 選択なしで・古い選択で送らない ----
type Step = "save" | "list" | "info";
const ORDERS: Step[][] = [["save", "list", "info"], ["save", "info", "list"], ["list", "save", "info"], ["list", "info", "save"], ["info", "save", "list"], ["info", "list", "save"]];
const SAVES: [string, { pluginId: string; modelId: string } | null][] = [["同じ", { pluginId: "claude", modelId: "sonnet" }], ["別のエージェント", { pluginId: "claude", modelId: "opus" }], ["消す", null]];
const START = { pluginId: "claude", modelId: "sonnet" };
const selOf = (a: { sessions: { remoteAgentsOf(n: string): { pluginId: string; modelId: string }[] } }): string => {
  const r = a.sessions.remoteAgentsOf("p1")[0];
  return r === undefined ? "選択なし" : r.modelId;
};
/** broker の一覧の答え・server-info の答え・選択の保存を 1 つずつ止め、order の順に放す。送った物と断りの理由を返す。 */
async function raceOnce(order: Step[], start: boolean, save: { pluginId: string; modelId: string } | null): Promise<{ sent: string[]; refused: string | null; atSend: string[] }> {
  await rm(join(dir, "sessions.json"), { force: true }); // 組ごとに別の center
  const a = await scene([{ id: "i1", name: "s1", caps: CAPS }]);
  await a.sessions.create({ name: "p1" });
  if (start) await a.sessions.setRemoteAgent("p1", "s1", START);
  const gate = (): { open: () => void; wait: Promise<void> } => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { open, wait };
  };
  const list = gate();
  const info = gate();
  let listCalls = 0;
  a.broker.onList = () => (++listCalls === 1 ? list.wait : undefined);
  const real = a.broker.inbound;
  let infoHeld = 0;
  a.broker.inbound = (m) => {
    // 最初の server-info の答えだけ止める
    if (++infoHeld === 1) void info.wait.then(() => real(m));
    else real(m);
  };
  const atSend: string[] = [];
  a.broker.beforeLaunch = () => void atSend.push(selOf(a));
  let result: "ok" | string = "";
  const p = a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }).then(
    () => (result = "ok"),
    (e: unknown) => (result = e instanceof RemoteAgentRefusal ? e.kind : `error:${e instanceof Error ? e.message : String(e)}`),
  );
  // 先に着いている待ちへ進める。止まった所（list・info の答え）の手前で足踏みしない
  await flush();
  for (const step of order) {
    if (step === "save") await a.sessions.setRemoteAgent("p1", "s1", save);
    else if (step === "list") list.open();
    else info.open();
    await flush();
  }
  list.open();
  info.open();
  await until("送る・断るのどちらかで終わる", () => result !== "", () => `order=${order.join(">")}`);
  await p;
  await a.link.close();
  return { sent: a.launched().map((l) => String((l.sel as { modelId?: string } | undefined)?.modelId ?? "選択なし")), refused: result === "ok" ? null : result, atSend };
}

for (const start of [false, true]) {
  test(`送る間の保存（始めの選択 ${start ? "在り" : "無し"}）× 保存の中身 × 終わる順 6 通り: 選択なしで・古い選択で送らない`, async () => {
    const rows: string[] = [];
    for (const [what, save] of SAVES) {
      for (const order of ORDERS) {
        const r = await raceOnce(order, start, save);
        rows.push(`始め=${start ? "在り" : "無し"} 保存=${what} 順=${order.join(">")} → 送った=${JSON.stringify(r.sent)} 断り=${r.refused ?? "-"}`);
        assert.equal(r.sent.length, r.atSend.length);
        for (let i = 0; i < r.sent.length; i++) assert.equal(r.sent[i], r.atSend[i], `送った時に保存されていた選択と違う（選択なし・古い選択で送った）: ${rows.at(-1)}`);
        assert.ok(r.sent.length <= 1, `2 通以上送った: ${rows.at(-1)}`);
      }
    }
    console.log(rows.join("\n"));
  });
}

// 2.6.0: launch の選択の version 2（採用版・catalogRevision・requestId）。Center のカタログに採用の在る plugin だけ version 2 で送る。
const CAPS2: WorkerCapabilities = { ...CAPS, launchSchemaVersions: [1, 2] };
const catalogOf = (revision: number, plugins: Array<[string, string, boolean]>) => ({ revision, plugins: plugins.map(([pluginId, pluginVersion, enabled]) => ({ pluginId, pluginVersion, enabled })) });

test("version 2: カタログに採用の在る plugin は、採用版・catalogRevision・requestId を付けて送る。カタログは送るたびに引き、requestId は launch ごとに別", async () => {
  let cat = catalogOf(7, [["claude", "1.2.3", true]]);
  let n = 0;
  const a = setup(() => ["--verbose"], undefined, { catalog: () => cat, newRequestId: () => `req-${++n}` });
  a.answers.s1 = withCaps(CAPS2, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launches, [{ server: "s1", arg: { parentId: "p1-cap", prompt: "go", ws: WS, agentSelection: { version: 2, pluginId: "claude", modelId: "sonnet", pluginVersion: "1.2.3", catalogRevision: 7 }, requestId: "req-1" } }]);
  assert.ok(a.managerLogs.some((l) => l.includes("version 2") && l.includes("claude@1.2.3") && l.includes("catalogRevision=7") && l.includes("requestId=req-1")), "version 2 で送った事を log に出す");
  cat = catalogOf(8, [["claude", "1.3.0", true]]);
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "again" });
  assert.equal(a.launches.length, 2);
  assert.deepEqual(a.launches[1]?.arg.agentSelection, { version: 2, pluginId: "claude", modelId: "sonnet", pluginVersion: "1.3.0", catalogRevision: 8 });
  assert.equal(a.launches[1]?.arg.requestId, "req-2");
});

test("version 2: requestId を作る口を渡さなければ UUID", async () => {
  const a = setup(undefined, undefined, { catalog: () => catalogOf(1, [["claude", "1.0.0", true]]) });
  a.answers.s1 = withCaps(CAPS2, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "opus");
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.match(String(a.launches[0]?.arg.requestId), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(a.launches[0]?.arg.agentSelection?.version, 2);
});

test("version 2: 採用は在るが相手の能力に version 2 が無ければ 0 通（version 1 に落とさない）", async () => {
  const a = setup(undefined, undefined, { catalog: () => catalogOf(7, [["claude", "1.2.3", true]]), newRequestId: () => "req-x" });
  a.answers.s1 = withCaps(CAPS); // launchSchemaVersions が無い（2.5.0 の Server）
  a.answers.s2 = withCaps({ ...CAPS, launchSchemaVersions: [1] }, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.remoteAgents.save("p1", "s2", "claude", "sonnet");
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unsupported-server");
  await refused(a.remotes.send({ owner: "p1", server: "s2", prompt: "go" }), "unsupported-server");
  assert.deepEqual(a.launches, []);
});

test("version 2: 採用が無効なら 0 通。採用の無い plugin と、カタログが undefined の時は今までの version 1（requestId なし）", async () => {
  let cat: ReturnType<typeof catalogOf> | undefined = catalogOf(7, [["claude", "1.2.3", false]]);
  const a = setup(undefined, undefined, { catalog: () => cat, newRequestId: () => "req-x" });
  a.answers.s1 = withCaps(CAPS2, "2.6.0");
  a.answers.s2 = withCaps(CAPS2, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  await a.remoteAgents.save("p1", "s2", "codex", "gpt-x");
  await refused(a.remotes.send({ owner: "p1", server: "s1", prompt: "go" }), "unknown-plugin");
  assert.deepEqual(a.launches, []);
  // codex はカタログに採用が無い → version 1
  await a.remotes.send({ owner: "p1", server: "s2", prompt: "go" });
  assert.deepEqual(a.launches.map((l) => [l.server, l.arg.agentSelection, l.arg.requestId]), [["s2", { version: 1, pluginId: "codex", modelId: "gpt-x" }, undefined]]);
  assert.ok(!("requestId" in a.launches[0]!.arg), "version 1 の launch に requestId の項目を作らない");
  // カタログが引けない（undefined）→ version 1
  cat = undefined;
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.deepEqual(a.launches[1]?.arg.agentSelection, { version: 1, pluginId: "claude", modelId: "sonnet" });
  assert.ok(!("requestId" in a.launches[1]!.arg));
});

test("version 2: 選択の無い session の launch は、カタログを渡しても今までと同じ（agentSelection も requestId も無い）", async () => {
  const a = setup(() => ["--verbose"], undefined, { catalog: () => catalogOf(7, [["claude", "1.2.3", true]]), newRequestId: () => "req-x" });
  a.answers.s1 = withCaps(CAPS2, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.equal(a.launches.length, 1);
  assert.ok(!("agentSelection" in a.launches[0]!.arg) && !("requestId" in a.launches[0]!.arg));
});

// Sam の判断（2026-12-24T00:57:46Z）: version 1 は従来の組み込みの互換経路だけ。Kuroco の採用が要る plugin を、カタログ未提供・項目無し・revision 0 で version 1 へ黙って落とさない。
test("version 2: 組み込みでない plugin は、カタログ未提供・項目無しなら送らない。採用が在っても revision が 1 未満なら送らない。組み込みは今までの version 1", async () => {
  const { negotiateSelection } = await import("../src/remote-agents.js");
  let ids = 0;
  const rid = (): string => `req-${++ids}`;
  const ext = { pluginId: "acme-agent", modelId: "m1" };
  for (const cat of [undefined, catalogOf(7, [["claude", "1.2.3", true]]), catalogOf(0, [])]) {
    const r = negotiateSelection(CAPS2, "s1", ext, cat, rid);
    assert.equal(r.ok, false, `組み込みでない plugin を version 1 で通した: ${JSON.stringify(cat)}`);
    if (!r.ok) { assert.equal(r.kind, "unknown-plugin"); assert.ok(r.message.includes("acme-agent")); }
  }
  for (const sel of [ext, { pluginId: "claude", modelId: "sonnet" }]) {
    const r = negotiateSelection(CAPS2, "s1", sel, catalogOf(0, [[sel.pluginId, "1.0.0", true]]), rid);
    assert.equal(r.ok, false, `revision 0 の採用を通した: ${sel.pluginId}`);
  }
  for (const pluginId of ["claude", "codex", "jai"]) {
    for (const cat of [undefined, catalogOf(7, [])]) {
      assert.deepEqual(negotiateSelection(CAPS2, "s1", { pluginId, modelId: "m" }, cat, rid), { ok: true, agentSelection: { version: 1, pluginId, modelId: "m" } });
    }
  }
  // 組み込みかどうかは渡した口で決まる（名前から推定しない）
  assert.equal(negotiateSelection(CAPS2, "s1", { pluginId: "claude", modelId: "m" }, undefined, rid, () => false).ok, false);
  assert.equal(ids, 0, "断る時・version 1 の時に requestId を作らない");
});

test("version 2: remote_send の返り値と控えに requestId が載る（cap が断りの request-id と突き合わせる）。version 1 の launch に替わると消える", async () => {
  let cat: ReturnType<typeof catalogOf> | undefined = catalogOf(7, [["claude", "1.2.3", true]]);
  let n = 0;
  const a = setup(() => ["--verbose"], undefined, { catalog: () => cat, newRequestId: () => `req-${++n}` });
  a.answers.s1 = withCaps(CAPS2, "2.6.0");
  await a.sessions.create({ name: "p1" });
  await a.remoteAgents.save("p1", "s1", "claude", "sonnet");
  const r1 = await a.remotes.send({ owner: "p1", server: "s1", prompt: "go" });
  assert.equal(r1.requestId, "req-1");
  assert.equal(recs.find((r) => r.session === "p1" && r.server === "s1")?.requestId, "req-1");
  const r2 = await a.remotes.send({ owner: "p1", server: "s1", prompt: "again" });
  assert.equal(r2.requestId, "req-2");
  assert.equal(recs.find((r) => r.session === "p1" && r.server === "s1")?.requestId, "req-2", "控えは最後の launch の物");
  cat = undefined;
  const r3 = await a.remotes.send({ owner: "p1", server: "s1", prompt: "v1" });
  assert.equal("requestId" in r3, false);
  assert.equal(a.launches[2]?.arg.requestId, undefined);
  const kept = recs.find((r) => r.session === "p1" && r.server === "s1");
  assert.equal(kept !== undefined && "requestId" in kept, false, "version 1 の launch の後は控えに残さない");
  assert.equal(kept?.pluginId, "claude");
});
