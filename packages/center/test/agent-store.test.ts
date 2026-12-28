import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore } from "../src/store.js";
import { fileURLToPath } from "node:url";
import { listAgents } from "../src/agents/registry.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  const sup = {
    add: (p: ProjectConfig) => {
      calls.push(`add:${p.name}`);
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      calls.push(`start:${n}`);
      const s = map.get(n)!;
      s.state = "connected";
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-agent-store-"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const rec = (name: string, extra: Partial<SavedSession> = {}): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z", ...extra });
const setup = () => {
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const agentStore = createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {});
  const mgr = createSessionManager({ config, supervisor: fs.sup, store, agentStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] } } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr };
};
const raw = (f: string) => readFile(join(dir, f), "utf8");

test("項目の無い保存は claude として読め、起こされ、保存は書き換わらない", async () => {
  const body = `${JSON.stringify([rec("old")], null, 2)}\n`;
  await writeFile(join(dir, "sessions.json"), body);
  const { mgr, calls } = setup();
  await mgr.restore();
  // 0.1.102: 会話の道で起こす（端末の start は呼ばない）
  assert.deepEqual(calls, ["add:old"]);
  assert.equal(mgr.isConversationSession?.("old"), true);
  const [s] = mgr.list();
  assert.equal(s.agent, "claude");
  assert.equal(s.capabilities?.label, "Claude");
  // 0.1.102: 印の無い保存は会話の道へ引き継ぐので、会話の印だけ書き足される（agent の項目は書かない）
  // #228: repository の無い記録には、新しい配置への移行の用意の状態も一緒に書かれる（前の版は未知の項目として保持する）
  const after = JSON.parse(await raw("sessions.json")) as SavedSession[];
  assert.deepEqual(after.map((r) => ({ ...r, conversationId: undefined })), [{ ...rec("old"), repositoryMigration: { state: "prepared" }, conversation: true, conversationId: undefined }]);
  assert.equal(after[0].agent, undefined);
});

test("claude の session を作っても、claude の記録に agent の項目は書かない。agent-sessions.json も作らない", async () => {
  const { mgr } = setup();
  await mgr.create({ name: "a", agent: "claude" });
  const saved = JSON.parse(await raw("sessions.json")) as SavedSession[];
  assert.deepEqual(Object.keys(saved[0]).filter((k) => k !== "conversationId").sort(), ["conversation", "createdAt", "name", "path", "permissionMode", "repository"]);
  await assert.rejects(raw("agent-sessions.json"));
});

test("この版で使えないエージェントの session（agent-sessions.json と sessions.json の両方）は起こさず、一覧に出し、消さない", async () => {
  const cx = rec("cx", { agent: "gemini", agentConfig: { x: 1 }, conversationId: "c-1" });
  const mainOdd = rec("odd", { agent: "future" });
  const agentBody = `${JSON.stringify([cx], null, 2)}\n`;
  await writeFile(join(dir, "agent-sessions.json"), agentBody);
  await writeFile(join(dir, "sessions.json"), `${JSON.stringify([rec("cl"), mainOdd], null, 2)}\n`);
  const { mgr, calls } = setup();
  await mgr.restore();
  assert.deepEqual(calls, ["add:cl"]);
  assert.equal(mgr.isConversationSession?.("cl"), true);
  const byName = Object.fromEntries(mgr.list().map((s) => [s.name, s]));
  assert.equal(byName.cx.agent, "gemini");
  assert.equal(byName.cx.capabilities, null);
  assert.equal(byName.cx.state, "stopped");
  assert.match(byName.cx.lastError ?? "", /使えないエージェント/);
  assert.equal(byName.odd.agent, "future");
  assert.equal(byName.cl.agent, "claude");
  // 保存: claude の session を作っても、使えない物は残る（sessions.json では元の場所、agent-sessions.json は触らない）
  await mgr.create({ name: "new" });
  const main = JSON.parse(await raw("sessions.json")) as SavedSession[];
  assert.deepEqual(main.map((r) => r.name).sort(), ["cl", "new", "odd"]);
  assert.equal(main.find((r) => r.name === "odd")?.agent, "future");
  assert.equal(await raw("agent-sessions.json"), agentBody);
});

test("使えないエージェントの session と同じ名前は作れない。使えない agent の create は理由つきで断り、何も保存しない", async () => {
  await writeFile(join(dir, "agent-sessions.json"), `${JSON.stringify([rec("cx", { agent: "gemini" })])}\n`);
  const { mgr, calls } = setup();
  await mgr.restore();
  await assert.rejects(mgr.create({ name: "cx" }), /既に使われている/);
  await assert.rejects(mgr.create({ name: "n2", agent: "gemini" }), /gemini は使えない: この版の center では使えないエージェント/);
  assert.deepEqual(calls, []);
  await assert.rejects(raw("sessions.json"));
});

test("agents の一覧: claude は常に使える。codex は実行 file が確かめられた時だけ選べ、無い host では理由が出る", async () => {
  const { probeAgents } = await import("../src/agents/registry.js");
  await probeAgents(async () => ({ ok: false, reason: "codex が見つからない" }));
  let a = listAgents();
  assert.deepEqual(a.slice(0, 2).map((x) => [x.id, x.available, x.reason]), [["claude", true, null], ["codex", false, "codex が見つからない"]]);
  // jai は host の SDK の addon を実際に確かめるので、形だけ見る（選べない時は理由が出る）
  assert.deepEqual(a.map((x) => x.id), ["claude", "codex", "jai"]);
  assert.equal(a[2].available, a[2].reason === null);
  await probeAgents(async () => ({ ok: true, path: "/x/codex", source: "PATH", version: "9.9.9" }));
  a = listAgents();
  assert.deepEqual(a.slice(0, 2).map((x) => [x.id, x.available, x.reason]), [["claude", true, null], ["codex", true, null]]);
  assert.equal(a[2].id, "jai");
  assert.equal(a[0].capabilities?.remoteUrl, true);
  assert.equal(a[1].capabilities?.remoteUrl, false);
  await probeAgents(async () => ({ ok: false, reason: "戻す" }));
});
