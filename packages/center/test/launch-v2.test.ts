// EP-W1a: 起動要求の選択 version 2（Center 側）。Server の受け取りは別の作業。
import assert from "node:assert/strict";
import { test } from "node:test";
import { readRemoteAgents } from "../src/remote-agent-record.js";
import { type RemoteManager, type RemoteRecord } from "../src/remotes.js";
import { createStartedRemotes as createRemoteManager } from "./helpers/started-manager.js";
import type { LaunchInput, ServerLink } from "../src/server-link.js";
import { createWorkerTracker } from "../src/worker-ws.js";
import { buildSelectionV2, type LaunchCatalogView } from "../src/launch-v2.js";

const WS = "ws://10.0.0.5:7910/ws/worker?token=tok";
const SERVER = "bantou-server-aaaaaaaaaa";
const caps = (versions?: number[]) => ({ launchSchemaVersion: 1, ...(versions ? { launchSchemaVersions: versions } : {}), agents: [{ pluginId: "claude", models: [{ modelId: "opus", label: "Opus" }] }] });

function setup(o: { versions?: number[]; plugins?: Array<{ pluginId: string; enabled: boolean; pluginVersion: string }>; models?: string[] | undefined; revision?: number; noCatalog?: boolean }) {
  const launches: LaunchInput[] = [];
  const tasks: string[] = [];
  const link = {
    name: "c", connect: async () => {}, connected: () => true,
    launch: async (_s: string, i: LaunchInput) => void launches.push(i),
    stop: async () => {}, reply: async () => {}, requestServerInfo: async () => {}, sendCenterInfo: async () => {},
    onCenterInfoRequest: () => {},
    targetOf: async (s: string) => ({ ok: true as const, name: s, peerId: `id-${s}` }),
    peerOf: async () => ({ ok: true as const, peerId: "id-1" }),
    freshServerInfo: async () => ({ ok: true as const, peerId: "id-1", info: { workerCapabilities: caps(o.versions) } }),
    serverVersionOf: () => undefined, notifyPeer: async () => ({ ok: false, reason: "n/a" }), listServers: async () => [],
    bridgeLegacy: async () => {}, connectKeeping: async () => {}, peerMarkOf: async () => null, hasPeer: async () => null, close: async () => {},
  } as unknown as ServerLink;
  let saved: RemoteRecord[] = [];
  const view: LaunchCatalogView = {
    snapshot: () => ({ revision: o.revision ?? 7, plugins: o.plugins ?? [{ pluginId: "claude", enabled: true, pluginVersion: "1.4.0" }] }),
    ...("models" in o ? { modelIds: () => o.models } : {}),
  };
  const manager: RemoteManager = createRemoteManager({
    link,
    store: { load: async () => saved, save: async (r: RemoteRecord[]) => void (saved = r) } as never,
    log: () => {},
    tracker: createWorkerTracker({ now: () => 1, silentMs: 60_000 }),
    wsUrl: () => WS,
    agentSelections: () => readRemoteAgents([{ server: SERVER, pluginId: "claude", modelId: "opus" }]),
    ...(o.noCatalog ? {} : { launchCatalog: view }),
    memoryEvents: { task: (_s, x) => void tasks.push(x.taskId), reply: () => {} },
    summaryCheckMs: 0,
  } as never);
  return { manager, launches, tasks };
}
const send = (m: RemoteManager) => m.send({ owner: "pm1", server: SERVER, prompt: "do it" });

test("対応 Server へ version 2: pluginVersion・catalogRevision・requestId を付け、設定本体・取得先・認証・起動命令は載せない。未配置でも送る", async () => {
  const s = setup({ versions: [1, 2], revision: 9 });
  await send(s.manager);
  assert.equal(s.launches.length, 1);
  const l = s.launches[0]!;
  assert.deepEqual(l.agentSelection, { version: 2, pluginId: "claude", modelId: "opus", pluginVersion: "1.4.0", catalogRevision: 9 });
  assert.equal(typeof l.requestId, "string");
  const text = JSON.stringify(l);
  for (const k of ["settings", "source", "artifacts", "execution", "token", "command", "credential"]) assert.equal(text.includes(`"${k}"`), false, k);
  assert.equal("workerArgs" in l, false);
  assert.equal("model" in l, false);
});

test("依頼 ID は launch の requestId と記録の taskId で同じ", async () => {
  const s = setup({ versions: [1, 2] });
  await send(s.manager);
  assert.equal(s.tasks.length, 1);
  assert.equal(s.launches[0]!.requestId, s.tasks[0]);
});

test("旧 Server（launchSchemaVersions に 2 が無い）には version 2 を送らない。今の version 1 の道", async () => {
  const s = setup({ versions: undefined });
  await send(s.manager);
  assert.deepEqual(s.launches[0]!.agentSelection, { version: 1, pluginId: "claude", modelId: "opus" });
  assert.equal("requestId" in s.launches[0]!, false);
  const t = setup({ versions: [1] });
  await send(t.manager);
  assert.equal(t.launches[0]!.agentSelection!.version, 1);
});

test("カタログに無い・無効の pluginId は送らずに断る", async () => {
  const none = setup({ versions: [1, 2], plugins: [] });
  await assert.rejects(send(none.manager), /カタログに「claude」が無い/);
  assert.equal(none.launches.length, 0);
  const off = setup({ versions: [1, 2], plugins: [{ pluginId: "claude", enabled: false, pluginVersion: "1.4.0" }] });
  await assert.rejects(send(off.manager), /無効/);
  assert.equal(off.launches.length, 0);
});

test("採用版の manifest に無いモデルは送らずに断る。在れば送る", async () => {
  const no = setup({ versions: [1, 2], models: ["sonnet"] });
  await assert.rejects(send(no.manager), /モデル「opus」が無い/);
  assert.equal(no.launches.length, 0);
  const yes = setup({ versions: [1, 2], models: ["opus"] });
  await send(yes.manager);
  assert.equal(yes.launches.length, 1);
});

test("カタログの読み口が無い Center は今までの version 1", async () => {
  const s = setup({ versions: [1, 2], noCatalog: true });
  await send(s.manager);
  assert.equal(s.launches[0]!.agentSelection!.version, 1);
});

import { launchCatalogOf } from "../src/launch-v2.js";
test("launchCatalogOf: manifest のモデルで照合し、無いモデルは断る。manifest が読めない時は断らない", () => {
  const store = { snapshot: () => ({ revision: 3, plugins: [{ pluginId: "claude", enabled: true, pluginVersion: "1.4.0" }] }) };
  const withM = launchCatalogOf(store, { manifestOf: () => ({ models: { models: [{ id: "opus" }, { id: "sonnet" }] } }) });
  assert.equal(buildSelectionV2(withM, { pluginId: "claude", modelId: "opus" }).ok, true);
  const bad = buildSelectionV2(withM, { pluginId: "claude", modelId: "nope" });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.reason, "unknown-model");
  for (const d of [undefined, { manifestOf: () => null }]) assert.equal(buildSelectionV2(launchCatalogOf(store, d), { pluginId: "claude", modelId: "nope" }).ok, true);
});
