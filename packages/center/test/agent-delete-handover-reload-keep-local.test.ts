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
  writeFileSync(join(dir, "sessions.json"), JSON.stringify([{ ...base, name: "w", agentId: "claude", sleeping: true, conversationId: "old-c" }, { ...base, name: "z", agentId: "claude", sleeping: true }]));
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


const rows = (dir: string): Record<string, any>[] => JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8"));
const row = (dir: string, n: string): Record<string, any> | undefined => rows(dir).find((r) => r.name === n);
/** 読み直しを失敗させてから op を行い、次の保存（op 自身の保存）で戻った後の file を見る。 */
async function afterFail(op: (t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>, check: (t: Awaited<ReturnType<typeof setup>>) => void) {
  let fail = true;
  const t = await setup(() => fail);
  try {
    await assert.rejects(t.mgr.runHandover(async () => 1, () => true), /読み直せない/);
    fail = false;
    await op(t);
    await t.mgr.flushPersists?.(3000);
    check(t);
  } finally { for (const s of t.mgr.list()) await t.mgr.stop(s.name).catch(() => {}); t.done(); }
}

test("読み直しの失敗の後: sleep の手元の値が次の保存で残る", async () => {
  // w を先に起こしてから、読み直しを失敗させる代わりに: 起こした状態の手元（sleeping 無し）を眠らせる
  await afterFail(async (t) => { await t.mgr.wake("w").catch(() => {}); await t.mgr.sleep("w"); }, (t) => {
    assert.equal(row(t.dir, "w")?.sleeping, true);
    assert.equal(t.mgr.list().find((s) => s.name === "w")?.sleeping, true);
  });
});
test("読み直しの失敗の後: wake が次の保存で残る（file の sleeping に戻らない）", async () => {
  await afterFail((t) => t.mgr.wake("z").catch(() => undefined), (t) => {
    assert.notEqual(row(t.dir, "z")?.sleeping, true, "起こした");
  });
});
test("読み直しの失敗の後: rename が次の保存で残る", async () => {
  await afterFail((t) => t.mgr.update({ name: "z", newName: "z2" }), (t) => {
    const names = rows(t.dir).map((r) => r.name);
    assert.ok(names.includes("z2") && !names.includes("z"), names.join(","));
  });
});
test("読み直しの失敗の後: 設定の変更が次の保存で残る", async () => {
  await afterFail((t) => t.mgr.updateSettings("w", { instructions: "hello" } as never), (t) => {
    assert.equal(row(t.dir, "w")?.settings?.instructions, "hello");
  });
});
test("読み直しの失敗の後: session の作成と削除が次の保存で残る", async () => {
  await afterFail(async (t) => { await t.mgr.create({ name: "n1", path: join(t.dir, "n1"), start: false }); await t.mgr.delete("z"); }, (t) => {
    const names = rows(t.dir).map((r) => r.name);
    assert.ok(names.includes("n1") && !names.includes("z"), names.join(","));
  });
});
test("読み直しの失敗の後: 引き継ぎが動かした行（定義・モデル・履歴）は file の値、手元の他の項目は手元の値", async () => {
  let fail = true;
  const t = await setup(() => fail);
  try {
    await assert.rejects(t.mgr.runHandover(async () => {
      const r = rows(t.dir);
      const w = r.find((x) => x.name === "w")!;
      w.agentId = "new-def"; w.modelId = "m-new"; w.agentConfig = { model: "m-new-v" }; delete w.conversationId;
      w.previousSessions = [{ agentId: "claude", kind: "claude", providerSessionId: "old-c", at: "t" }];
      writeFileSync(join(t.dir, "sessions.json"), JSON.stringify(r));
      return 1;
    }, () => true), /読み直せない/);
    fail = false;
    await t.mgr.update({ name: "z", newName: "z2" });
    await t.mgr.flushPersists?.(3000);
    const w = row(t.dir, "w")!;
    assert.equal(w.agentId, "new-def");
    assert.equal(w.modelId, "m-new");
    assert.equal(w.agentConfig?.model, "m-new-v");
    assert.equal(w.previousSessions?.[0]?.providerSessionId, "old-c");
    assert.equal(w.conversationId, undefined);
    assert.ok(rows(t.dir).some((r) => r.name === "z2"));
  } finally { for (const s of t.mgr.list()) await t.mgr.stop(s.name).catch(() => {}); t.done(); }
});

