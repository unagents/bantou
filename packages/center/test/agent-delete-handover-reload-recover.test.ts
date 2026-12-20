/** 引き継ぎの後の読み直しに失敗しても、次の保存の入口で読み直しを 1 回試して戻る。駄目なら断り、log は 1 回だけ。止める時は固まらない。 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore, type JsonListStore } from "../src/store.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  return { add: (p: ProjectConfig) => void map.set(p.name, mk(p)), remove: async (n: string) => void map.delete(n), start: async (n: string) => ({ ...map.get(n)! }), stop: async (n: string) => ({ ...map.get(n)! }), setInstructions() {}, setAddDirs() {}, setOutputStyle() {}, setMemory() {}, status: (n: string) => ({ ...map.get(n)! }), list: () => [...map.values()].map((s) => ({ ...s })) } as unknown as RemoteControlSupervisor;
}
async function setup(failLoads: () => boolean) {
  const dir = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-rr-"));
  const logs: string[] = [];
  const base = { path: join(dir, "p"), permissionMode: "acceptEdits", createdAt: "2026-01-02T00:00:00.000Z" };
  writeFileSync(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "w", agentId: "claude", sleeping: true }]));
  const config = parseConfig({ conversationView: false, workspace: join(dir, "ws") }, join(dir, "c.json"));
  const inner = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  let loads = 0;
  const store: JsonListStore<SavedSession> = {
    lazy: true,
    load: async () => { if (loads++ > 0 && failLoads()) throw new Error("load boom"); return inner.load(); },
    save: (items) => inner.save(items),
  };
  const mgr = createSessionManager({ config, supervisor: fakeSupervisor(), store, log: (m: string) => void logs.push(m), waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE] } } as never);
  await mgr.restore();
  return { dir, mgr, logs, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("読み直しが 1 回だけ失敗 → 次の保存で読み直しが通り、解けて保存される", async () => {
  let fail = true;
  const t = await setup(() => fail);
  try {
    await assert.rejects(t.mgr.runHandover(async () => 1, () => true), /読み直せない/);
    fail = false; // 失敗は 1 回だけ
    await t.mgr.create({ name: "n1", path: join(t.dir, "n1") }).catch(() => {});
    const names = (JSON.parse(readFileSync(join(t.dir, "sessions.json"), "utf8")) as { name: string }[]).map((r) => r.name);
    assert.ok(names.includes("n1"), "解けて保存された: " + names.join(","));
  } finally { for (const s of t.mgr.list()) await t.mgr.stop(s.name).catch(() => {}); t.done(); }
});

test("読み直しが失敗し続ける → 保存は断り、log は 1 回だけ。停止（flushPersists）は固まらない", async () => {
  const t = await setup(() => true);
  try {
    await assert.rejects(t.mgr.runHandover(async () => 1, () => true), /読み直せない/);
    for (let i = 0; i < 3; i++) await assert.rejects(t.mgr.create({ name: `m${i}`, path: join(t.dir, `m${i}`) }));
    assert.equal(t.logs.filter((l) => l.includes("保存しない")).length, 1, "同じ理由の log は 1 回だけ");
    const started = Date.now();
    await t.mgr.flushPersists?.(3000);
    assert.ok(Date.now() - started < 2500, "停止が固まらない");
  } finally { for (const s of t.mgr.list()) await t.mgr.stop(s.name).catch(() => {}); t.done(); }
});
