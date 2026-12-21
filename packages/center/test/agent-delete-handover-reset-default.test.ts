// #13 AP13-17: 計画の後に既定へ戻すと、移し先の既定になる（本物の道）。

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../src/agent-delete-handover.js";
import { createHandoverPort } from "../src/handover-port.js";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";

import { fakeCodexOnPath } from "./helpers/handover-center.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
let dir: string;
/** host の codex は使わない（版の確かめは PATH の先頭の偽物、会話の子は fixtures の偽の app-server）。 */
let restorePath: () => void = () => undefined;
beforeEach(async () => {
  const base = resolve(import.meta.dirname ?? ".", "..", ".test-tmp");
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "prodwire-"));
  restorePath = fakeCodexOnPath(dir, "usable");
});
const mgrs: Array<{ list(): Array<{ name: string }>; stop(n: string): Promise<unknown> }> = [];
afterEach(async () => { restorePath(); for (const m of mgrs.splice(0)) { for (const x of m.list()) await m.stop(x.name).catch(() => undefined); await (m as { flushPersists?(ms: number): Promise<void> }).flushPersists?.(3000); } await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const mkA = (id: string, kind: string, createdAt: string, extra: object = {}) => ({ id, name: id, kind, createdAt, home: "own", method: null, color: "indigo", ...extra });
const A1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z");
const A2 = mkA("a-2", "claude", "2026-02-01T00:00:00.000Z", { defaultModelId: "sonnet" });
const A3 = mkA("a-3", "codex", "2026-03-01T00:00:00.000Z");

/** start / stop を数える stub。 */
function countingSupervisor(calls: { start: string[]; stop: string[] }) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => { calls.start.push(n); return { ...map.get(n)! }; }, stop: async (n: string) => { calls.stop.push(n); return { ...map.get(n)! }; }, setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}

async function seed(agents: object[], defaultAgentId: string, main: object[]) {
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  await writeFile(join(dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId, agents }));
  await writeFile(join(dir, "sessions.json"), JSON.stringify(main.map((r) => ({ ...base, ...r }))));
  await writeFile(join(dir, "agent-sessions.json"), "[]");
}
/** center の起動 1 回分（daemon と同じ順: handover.resume → restore。port は daemon と同じ createHandoverPort）。 */
async function boot(o: { running?: Set<string>; applyFails?: boolean } = {}) {
  const running = o.running ?? new Set<string>();
  const calls = { start: [] as string[], stop: [] as string[] };
  const handover = createAgentDeleteHandover({ dir, isRunning: (n) => running.has(n) });
  await handover.resume();
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: countingSupervisor(calls), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] }, handover: { ...handover, applyDeferred: (n: string) => (o.applyFails ? Promise.reject(new Error("適用できない")) : handover.applyDeferred(n)) } } as never);
  await mgr.restore();
  mgrs.push(mgr as never);
  const port = createHandoverPort(handover, () => mgr);
  return { mgr, handover, port, calls, running };
}
const rows = (f: string): any[] => JSON.parse(readFileSync(join(dir, f), "utf8"));
const named = (n: string): any[] => [...rows("sessions.json"), ...rows("agent-sessions.json")].filter((r) => r.name === n);


const B1 = mkA("a-1", "claude", "2026-01-01T00:00:00.000Z", { defaultModelId: "opus" });
const PLANNED = { name: "run", agentId: "a-2", conversationId: "c-run", modelId: "haiku", modelOverride: true, agentConfig: { model: "haiku" } };
// 注: 「一度既定に戻してから、計画の時と同じ値を選び直した」時は、印が計画の時と同じ値になり選び直しが消える（利用者の意図が分からないので直さない・決め済み）
for (const when of ["計画と適用の間（適用）", "保留の間（start の入口）", "起動の組み立て中（start 後の行）", "center を起こし直した後"] as const) {
  test(`計画の時の指定 haiku → 既定へ戻す → ${when}: 移し先の既定 opus・印なし`, async () => {
    await seed([B1, A2], "a-1", [PLANNED]);
    const running = new Set(["run"]);
    const b = await boot({ running });
    await b.port.remove("a-2"); // 実行中 = 保留
    await b.mgr.setModel("run", null); // 既定へ戻す（移し元の既定 sonnet・印なし）
    assert.equal(named("run")[0].modelOverride, undefined);
    running.clear();
    let m = b.mgr;
    if (when === "計画と適用の間（適用）") await b.mgr.applyDeferred("run");
    else if (when === "center を起こし直した後") m = (await boot()).mgr;
    else await b.mgr.start("run").catch(() => undefined);
    const r = named("run")[0];
    assert.equal(r.agentId, "a-1");
    assert.equal(r.modelId, "opus");
    assert.equal(r.modelOverride, undefined);
    assert.equal(r.agentConfig?.model, "opus", "起動の --model の値");
    const info = (m.list() as any[]).find((x) => x.name === "run");
    assert.equal(info.modelId, "opus");
    assert.equal(info.modelSource, "DEFAULT");
  });
}
test("計画の後に別の値 sonnet を選ぶ（印あり・計画と違う）: 残る", async () => {
  await seed([B1, A2], "a-1", [PLANNED]);
  const running = new Set(["run"]);
  const b = await boot({ running });
  await b.port.remove("a-2");
  await b.mgr.setModel("run", "sonnet");
  running.clear();
  await b.mgr.applyDeferred("run");
  const r = named("run")[0];
  assert.equal(r.modelId, "sonnet");
  assert.equal(r.modelOverride, true);
});
