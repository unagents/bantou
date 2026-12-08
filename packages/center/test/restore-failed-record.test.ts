/**
 * 復帰に失敗した記録は、保存から消さない。
 * 版を前に戻した間に、codex の session と同じ名前の claude の session を作ると、新しい版に戻した時に codex の復帰が「既に存在」で失敗し、
 * 次の保存で agent-sessions.json から codex の記録が消えていた。
 */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createJsonListStore } from "../src/store.js";

let dir: string;
let oldPath: string | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-restore-failed-"));
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "codex"), '#!/bin/sh\necho "codex-cli 99.0.0"\n');
  await chmod(join(bin, "codex"), 0o755);
  oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath ?? ""}`;
});
afterEach(async () => {
  process.env.PATH = oldPath;
  await new Promise((r) => setTimeout(r, 50));
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function strictSupervisor() {
  const map = new Map<string, RcStatus>();
  return {
    add: (p: { name: string; path: string }) => {
      if (map.has(p.name)) throw new Error(`既に存在: ${p.name}`);
      map.set(p.name, { project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null } as RcStatus);
    },
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => ({ ...map.get(n)!, state: "connected" as const, startedAt: new Date().toISOString() }),
    stop: async (n: string) => ({ ...map.get(n)! }),
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
}

const rec = (name: string, extra: Partial<SavedSession> = {}): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", sleeping: true, ...extra });

test("同じ名前の claude が在って codex の復帰が失敗しても、codex の記録は保存から消えず、一覧には同じ名前を 2 行出さない", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("dup"), rec("solo")]));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([rec("dup", { agent: "codex" })]));
  const logs: string[] = [];
  const mgr = createSessionManager({
    config: parseConfig({ workspace: join(dir, "ws") }, join(dir, "c.json")),
    supervisor: strictSupervisor(),
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    log: (m) => void logs.push(m),
    waitMs: 0,
  });
  await mgr.restore();
  assert.ok(logs.some((l) => l.includes("session 復帰失敗: dup") && l.includes("既に存在")), logs.join("\n"));
  assert.deepEqual(mgr.list().map((s) => s.name).sort(), ["dup", "solo"], "同じ名前を 2 行にしない");
  assert.equal(mgr.list().find((s) => s.name === "dup")?.agent, "claude");
  // 次の保存（別の session の作成・削除など）の後も、codex の記録が残る
  await mgr.delete("solo");
  const kept = JSON.parse(await readFile(join(dir, "agent-sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(kept.map((r) => [r.name, r.agent]), [["dup", "codex"]]);
  const main = JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];
  assert.deepEqual(main.map((r) => r.name), ["dup"]);
});

test("名前が重ならずに復帰が失敗した記録は、理由を添えて一覧に出て、保存からも消えない", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([rec("bad", { path: "relative/path" })]));
  const mgr = createSessionManager({
    config: parseConfig({ workspace: join(dir, "ws") }, join(dir, "c.json")),
    supervisor: strictSupervisor(),
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    log: () => {},
    waitMs: 0,
  });
  await mgr.restore();
  const row = mgr.list().find((s) => s.name === "bad");
  assert.equal(row?.state, "stopped");
  assert.match(row?.lastError ?? "", /復帰できない: 保存内容が不正/);
  await mgr.delete("bad");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")), []);
});
