import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";
import { fileURLToPath } from "node:url";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null });
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}
test("移した後の data を 今の版が読み書きしても session が消えない・旧い会話を再開しない（公開版 3e58eeed でも同じ結果を確認）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oldread-"));
  const base = { path: join(dir, "p"), permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z", unknownField: { keep: 1 } };
  const moved: SavedSession[] = [
    { ...base, name: "moved", agentId: "claude", previousSessions: [{ agentId: "a-old", kind: "codex", providerSessionId: "OLD-CONV", at: "t" }] } as never,
    { ...base, name: "unassigned", agentId: "a-gone", unassignedBy: { agentId: "a-gone", at: "t" } } as never,
    { ...base, name: "sleeper", agentId: "claude", sleeping: true, previousSessions: [{ agentId: "a-old", kind: "claude", providerSessionId: "OLD-2", at: "t" }] } as never,
  ];
  await writeFile(join(dir, "sessions.json"), JSON.stringify(moved));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([{ ...base, name: "cx", agent: "codex", agentId: "a-cdx", previousSessions: [{ agentId: "claude", kind: "claude", providerSessionId: "OLD-3", at: "t" }] }]));
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as never);
  await mgr.restore();
  void ("LIST", JSON.stringify(mgr.list().map((s) => ({ name: s.name, agent: s.agent, agentId: (s as any).agentId, state: s.state, sleeping: s.sleeping, lastError: s.lastError }))));
  await mgr.create({ name: "zz", path: join(dir, "zz") }).catch((e) => console.log("CREATE-ERR", String(e)));
  const main = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8"));
  const others = JSON.parse(await readFile(join(dir, "agent-sessions.json"), "utf8"));
  void ("MAIN", JSON.stringify(main.map((r: any) => ({ n: r.name, id: r.agentId, prev: r.previousSessions?.length, un: r.unassignedBy, conv: r.conversationId, uk: r.unknownField }))));
  void ("OTHERS", JSON.stringify(others.map((r: any) => ({ n: r.name, id: r.agentId, prev: r.previousSessions?.length, uk: r.unknownField }))));
  assert.deepEqual(main.map((r: any) => r.name).sort(), ["moved", "sleeper", "unassigned", "zz"]);
  assert.deepEqual(others.map((r: any) => r.name), ["cx"]);
  for (const n of ["moved", "unassigned", "sleeper"]) {
    const r = main.find((x: any) => x.name === n);
    assert.deepEqual(r.unknownField, { keep: 1 });
    assert.ok(r.previousSessions || r.unassignedBy, n);
  }
  assert.notEqual(main.find((x: any) => x.name === "moved").conversationId, "OLD-CONV", "旧い会話を再開しない");
  assert.equal(main.find((x: any) => x.name === "sleeper").sleeping, true);
  for (const x of mgr.list()) await mgr.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});
