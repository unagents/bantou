// AP43-1: リモートの Server で動かすエージェントとモデル。保存（sessions の remoteAgents）・起動の直前の照合・止めた時に 0 通・選択なしは今と同じ・ローカルと互いに影響しない。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import type { ServerInfoReply, WorkerCapabilities } from "@agent-hand/bantou-protocol";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteAgents, RemoteAgentRefusal } from "../src/remote-agents.js";
import { createRemoteManager, type RemoteRecord } from "../src/remotes.js";
import { queryResolvers } from "../src/graphql/resolvers/query.js";
import { createServerLink, type LaunchInput, type LinkClient, type LinkInbound, type LinkPeer, type ServerCapabilityEntry, type ServerLink } from "../src/server-link.js";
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
      return answers[server];
    },
    listCapabilities: async () => ({
      brokerError: null,
      servers: Object.keys(answers).map((name): ServerCapabilityEntry => {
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
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "center-remote-agents-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

function setup(workerArgs?: () => string[] | undefined, realLink?: ServerLink) {
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const events: string[] = [];
  const sessions = createSessionManager({ config, supervisor: fs.sup, store, centerStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, events: { publish: (e: { reason: string; name: string }) => void events.push(`${e.reason}:${e.name}`) } } as unknown as Parameters<typeof createSessionManager>[0]);
  mgrs.push(sessions);
  const fl = { ...fakeLink(), ...(realLink ? { link: realLink } : {}) };
  const remoteAgents = createRemoteAgents({ link: fl.link, sessions });
  let recs: RemoteRecord[] = [];
  const remotes = createRemoteManager({
    link: fl.link,
    store: { load: async () => recs, save: async (items: RemoteRecord[]) => void (recs = items) },
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => WS,
    ...(workerArgs ? { workerArgs } : {}),
    agentSelectionOf: (o, s) => remoteAgents.selectionOf(o, s),
    summaryCheckMs: 0,
  });
  return { ...fl, ...fs, sessions, remoteAgents, remotes, events };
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
  await a.sessions.setModel("p1", "claude-local");
  assert.deepEqual(a.sessions.remoteAgentsOf("p1"), [{ server: "s1", pluginId: "claude", modelId: "sonnet" }]);
  assert.deepEqual(a.agentConfig.get("p1"), { model: "claude-local" });
  await a.remoteAgents.remove("p1", "s1");
  assert.deepEqual(a.agentConfig.get("p1"), { model: "claude-local" }, "リモートの選択を消してもローカルの model は変わらない");
  assert.equal(a.sessions.list().find((s) => s.name === "p1")?.model, "claude-local");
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
  assert.deepEqual(list.servers, [{ name: "s1", connected: true, state: "known", version: "2.5.0", capabilities: CAPS }]);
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
