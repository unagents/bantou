// AP14-12 A: リモートのエージェントの選択（remoteAgents）が、session の操作の後も残り、新しい session には付かない事。
// 本物の SessionManager・本物の store（一時の state）。center の再起動は、同じ state で作り直す。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { MESSENGER_PROTOCOL, type ServerInfoReply, type WorkerCapabilities } from "@agent-hand/bantou-protocol";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteManager, type RemoteRecord } from "../src/remotes.js";
import { createWorkerTracker } from "../src/worker-ws.js";
import type { LaunchInput, ServerLink } from "../src/server-link.js";

void MESSENGER_PROTOCOL;
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const CAPS: WorkerCapabilities = { launchSchemaVersion: 1, agents: [{ pluginId: "claude", models: [{ modelId: "opus", label: "Opus" }, { modelId: "sonnet", label: "Sonnet" }], defaultModelId: "opus" }, { pluginId: "codex", models: [{ modelId: "gpt-x", label: "GPT X" }] }] };
const INFO = { protocol: "bantou", callType: "status", order: "server-info", version: "2.5.0", workerCapabilities: CAPS } as unknown as ServerInfoReply;
const S1 = { server: "s1", pluginId: "codex", modelId: "gpt-x" };
const S2 = { server: "s2", pluginId: "claude", modelId: "sonnet" };
const ODD = { server: "s3", pluginId: 5, modelId: ["x"], extra: "keep" }; // 読めない項目（知らない形）

let dir: string;
let config: Config;
const mgrs: { list(): { name: string }[] }[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(await mkdir(join(process.cwd(), ".test-tmp"), { recursive: true }).then(() => process.cwd(), () => process.cwd()), ".test-tmp", "center-remote-persist-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await (m as unknown as { stop(n: string): Promise<unknown> }).stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  return {
    add: (p: ProjectConfig) => void map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, startedAt: null, restarts: 0, lastError: null, instructions: false, auth: "ok", loginUrl: null, loginError: null } as unknown as RcStatus),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => ({ ...map.get(n)!, state: "connected" }),
    stop: async (n: string) => ({ ...map.get(n)!, state: "stopped" }),
    setAgentConfig: () => {}, setInstructions: () => {}, setAddDirs: () => {}, setOutputStyle: () => {}, setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
}

/** center を 1 回起こす（state は dir の file。呼ぶたびに作り直す = 再起動）。 */
async function boot() {
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const sessions = createSessionManager({ config, supervisor: fakeSupervisor(), store, centerStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] }, events: { publish: () => {} }, agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}), namedAgentInfo: (id: string) => (id === "a-one" || id === "a-two" ? { kind: "claude", name: id, isDefault: false } : id === "claude" ? { kind: "claude", name: "claude", isDefault: true } : null), namedLaunch: (id: string) => (id === "a-one" || id === "a-two" ? { executable: process.execPath, env: {} } : undefined) } as unknown as Parameters<typeof createSessionManager>[0]);
  mgrs.push(sessions);
  await sessions.restore();
  const launches: Array<{ server: string; arg: LaunchInput }> = [];
  const link = {
    launch: async (server: string, arg: LaunchInput) => void launches.push({ server, arg }),
    freshServerInfo: async (server: string) => ({ ok: true, peerId: `id-${server}`, info: INFO }),
    peerOf: async (server: string) => ({ ok: true, peerId: `id-${server}` }),
    targetOf: async (server: string) => ({ ok: true, name: server, peerId: `id-${server}` }),
    listCapabilities: async () => ({ brokerError: null, servers: [] }),
    connected: () => true,
    onCenterInfoRequest: () => {},
  } as unknown as ServerLink;
  let recs: RemoteRecord[] = [];
  const remotes = createRemoteManager({
    link, store: { load: async () => recs, save: async (x: RemoteRecord[]) => void (recs = x) }, log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }), wsUrl: () => "ws://10.0.0.5:7910/ws/worker?token=t",
    agentSelections: (o) => sessions.remoteAgentRecordOf(o), serversOf: (o) => sessions.serversOf(o), summaryCheckMs: 0,
  });
  await remotes.restore();
  /** remote_send を 1 回: 送られた選択（無ければ "選択なし"）。断られたら断りの文。 */
  const sendTo = async (owner: string, server: string): Promise<unknown> => {
    const before = launches.length;
    try { await remotes.send({ owner, server, prompt: "go" }); } catch (e) { return `断り:${(e as Error).message.slice(0, 40)}`; }
    const l = launches[before];
    return l ? ((l.arg.agentSelection as { pluginId: string; modelId: string } | undefined) ? `${(l.arg.agentSelection as { pluginId: string }).pluginId}/${(l.arg.agentSelection as { modelId: string }).modelId}` : "選択なし") : "送られず";
  };
  return { sessions, sendTo };
}
type B = Awaited<ReturnType<typeof boot>>;
const onDisk = async (name: string): Promise<unknown> => (JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[]).find((s) => s.name === name)?.remoteAgents;
const settle = async (b: B, owner: string, expected: unknown[], label: string): Promise<void> => {
  assert.deepEqual(await onDisk(owner), expected, `${label}: 記録`);
  assert.equal(await b.sendTo(owner, "s1"), "codex/gpt-x", `${label}: s1 に送られる選択`);
  assert.equal(await b.sendTo(owner, "s2"), "claude/sonnet", `${label}: ほかの Server s2 の選択`);
};

const OPS: Array<[string, (b: B, name: string) => Promise<string>]> = [
  ["眠る → 起こす", async (b, n) => { await b.sessions.sleep(n); await b.sessions.wake(n); return n; }],
  ["リセッション（restartFresh）", async (b, n) => { await b.sessions.restartFresh(n); return n; }],
  ["ローカルのモデルの替え", async (b, n) => { await b.sessions.setModel(n, "opus"); await b.sessions.setModel(n, null); return n; }],
  ["設定の変更（servers・instructions）", async (b, n) => { await b.sessions.updateSettings(n, { instructions: "x" } as never); return n; }],
  ["ローカルのエージェントの option の替え", async (b, n) => { await assert.rejects(b.sessions.setAgentOption(n, "effort", "high"), /このエージェントに無い設定/); return n; /* claude の option は model のみ。断られる事を確かめ（黙って握りつぶさない）、断りの後も選択が変わらない事を見る */ }],
  ["改名", async (b, n) => { await b.sessions.update({ name: n, newName: `${n}x` }); return `${n}x`; }],
  ["center の再起動（同じ state で作り直す）", async (_b, n) => { return n; }],
];

for (const [what, op] of OPS) {
  test(`A. ${what}: 選択（読めない項目も）が残り、送られる選択も同じ`, { timeout: 60_000 }, async () => {
    let b = await boot();
    await b.sessions.create({ name: "p1" });
    await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
    await b.sessions.setRemoteAgent("p1", "s2", { pluginId: "claude", modelId: "sonnet" });
    const want = await onDisk("p1");
    assert.deepEqual(want, [S1, S2]);
    const name = await op(b, "p1");
    if (what.startsWith("center")) b = await boot();
    await settle(b, name, [S1, S2], what);
    if (!what.startsWith("center")) { b = await boot(); await settle(b, name, [S1, S2], `${what} → 再起動`); }
  });
}

test("A. 読めない項目は、上の操作・保存・消去で黙って消えない（ほかの server の保存・消去でも残る）", { timeout: 60_000 }, async () => {
  let b = await boot();
  await b.sessions.create({ name: "p1" });
  await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  // 読めない項目を手で入れる（知らない形）
  const raw = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  (raw[0] as unknown as { remoteAgents: unknown[] }).remoteAgents.push(ODD);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(dir, "sessions.json"), JSON.stringify(raw));
  b = await boot();
  const want = [S1, ODD];
  await b.sessions.sleep("p1"); await b.sessions.wake("p1");
  assert.deepEqual(await onDisk("p1"), want, "眠り・起床");
  await b.sessions.restartFresh("p1");
  assert.deepEqual(await onDisk("p1"), want, "リセッション");
  await b.sessions.setModel("p1", "opus");
  assert.deepEqual(await onDisk("p1"), want, "モデル");
  await b.sessions.updateSettings("p1", { instructions: "y" } as never);
  assert.deepEqual(await onDisk("p1"), want, "設定");
  await b.sessions.update({ name: "p1", newName: "p2" });
  assert.deepEqual(await onDisk("p2"), want, "改名");
  b = await boot();
  assert.deepEqual(await onDisk("p2"), want, "再起動");
  await b.sessions.setRemoteAgent("p2", "s2", { pluginId: "claude", modelId: "sonnet" });
  assert.deepEqual(await onDisk("p2"), [S1, ODD, S2], "ほかの server の保存");
  await b.sessions.setRemoteAgent("p2", "s1", null);
  assert.deepEqual(await onDisk("p2"), [ODD, S2], "ほかの server の消去");
  // 読めない項目で送ると、黙って Claude を起動しない
  assert.match(String(await b.sendTo("p2", "s3")), /^断り:\[unreadable\]/);
});

test("A. 削除 → 同じ名前で作成: 前の選択が新しい session に付かない。選択を消した後の remote_send は選択なし（Claude）", { timeout: 60_000 }, async () => {
  let b = await boot();
  await b.sessions.create({ name: "p1" });
  await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  await b.sessions.delete("p1");
  await b.sessions.create({ name: "p1" });
  assert.equal(await onDisk("p1"), undefined);
  assert.deepEqual(b.sessions.remoteAgentsOf("p1"), []);
  assert.equal(await b.sendTo("p1", "s1"), "選択なし");
  b = await boot();
  assert.deepEqual(b.sessions.remoteAgentsOf("p1"), [], "再起動の後も付かない");
  // 改名した session の前の名前で作成しても付かない
  await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  await b.sessions.update({ name: "p1", newName: "p3" });
  await b.sessions.create({ name: "p1", path: join(dir, "other") });
  assert.deepEqual(b.sessions.remoteAgentsOf("p1"), [], "改名の前の名前の新しい session");
  assert.deepEqual(b.sessions.remoteAgentsOf("p3"), [{ server: "s1", pluginId: "codex", modelId: "gpt-x" }]);
  await b.sessions.setRemoteAgent("p3", "s1", null);
  assert.equal(await b.sendTo("p3", "s1"), "選択なし", "消した後は今までどおり");
});

test("A. 範囲（settings.servers）から外す → 戻す: 外れた間は送れず（0 通）、戻すと選択が残っている", { timeout: 60_000 }, async () => {
  const b = await boot();
  await b.sessions.create({ name: "p1" });
  await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  await b.sessions.updateSettings("p1", { servers: ["s2"] } as never);
  assert.deepEqual(await onDisk("p1"), [S1], "外しても記録は残る");
  const out = await b.sendTo("p1", "s1");
  assert.ok(String(out).startsWith("断り:"), `範囲外は断られる（remotes.ts の checkScope が throw する。送られない・黙って 0 通ではない）: ${String(out)}`);
  await b.sessions.updateSettings("p1", { servers: ["s1", "s2"] } as never);
  assert.equal(await b.sendTo("p1", "s1"), "codex/gpt-x", "戻すと同じ選択");
  await b.sessions.updateSettings("p1", { servers: null } as never);
});

test("A. ローカルのエージェントの替え（setAgent。名前つきの定義 2 つ）の後も、リモートの選択が残る", { timeout: 60_000 }, async () => {
  let b = await boot();
  await b.sessions.create({ name: "p1" });
  await b.sessions.setRemoteAgent("p1", "s1", { pluginId: "codex", modelId: "gpt-x" });
  await b.sessions.setRemoteAgent("p1", "s2", { pluginId: "claude", modelId: "sonnet" });
  await b.sessions.sleep("p1");
  for (const id of ["a-one", "a-two", "claude"]) {
    const res = await b.sessions.setAgent("p1", id, { acknowledgeNewConversation: true, refusal: () => null });
    assert.equal(res.info.agentId, id, `${id} に替わった`);
    await settle(b, "p1", [S1, S2], `setAgent → ${id}`);
  }
  b = await boot();
  await settle(b, "p1", [S1, S2], "setAgent → 再起動");
});
