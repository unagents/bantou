/**
 * 使用量の配線の通し（daemon.ts と同じ usage-wiring.ts + 本物の SessionManager + 偽の supervisor）。
 * 起動 → 使用量（claude: statusLine と会話の記録 / codex: 会話の記録の event）→ 一覧・購読の知らせ → 眠る → 起きる → リセッション、で center が動き続ける事。
 * 過去の不具合: contextUsage.get が sessions.list() を呼び、list → info → get → list… の無限再帰で center が落ちた。
 */
import assert from "node:assert/strict";
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { projectDirName } from "../src/agents/claude/context-usage.js";
import { parseConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../src/sessions.js";
import { createSessionActivityTracker } from "../src/session-activity.js";
import { createJsonListStore } from "../src/store.js";
import { setCodexProbeForTest } from "../src/agents/registry.js";
import { wireContextUsage } from "../src/usage-wiring.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-usage-wiring-"));
});
afterEach(async () => {
  setCodexProbeForTest({ ok: false, reason: "test 後" });
  await new Promise((r) => setTimeout(r, 50));
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function fakeSupervisor(paths: Record<string, string>) {
  const map = new Map<string, RcStatus>();
  for (const [name, path] of Object.entries(paths)) {
    map.set(name, { project: name, path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null } as RcStatus);
  }
  let seq = 0;
  return {
    add: () => {},
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      const s = map.get(n)!;
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = new Date(Date.now() + 1000 * ++seq).toISOString();
      return { ...s };
    },
    stop: async (n: string) => {
      const s = map.get(n)!;
      s.state = "stopped";
      s.pid = null;
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
}

const asst = (tokens: number): string =>
  JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { model: "claude-opus-5-5", usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });

test("使用量の配線: 起動 → 使用量 → 一覧・知らせ → 眠る → 起きる → リセッションで、無限再帰せず動き続ける", { timeout: 20_000 }, async () => {
  // restore() は codex の実行 file を確かめ直すので、版を答えるだけの偽の codex を PATH に置く
  const bin = join(dir, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "codex"), '#!/bin/sh\necho "codex-cli 99.0.0"\n');
  await chmod(join(bin, "codex"), 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath ?? ""}`;
  try {
    await body(dir);
  } finally {
    process.env.PATH = oldPath;
  }
});

async function body(dir: string): Promise<void> {
  const cdir = join(dir, "claude-config");
  const paths = { c1: join(dir, "c1"), x1: join(dir, "x1") };
  const saved: SavedSession[] = [
    { name: "c1", path: paths.c1, permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z" },
    { name: "x1", path: paths.x1, permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", agent: "codex" } as SavedSession,
  ];
  await writeFile(join(dir, "sessions.json"), JSON.stringify([saved[0]]));
  await writeFile(join(dir, "agent-sessions.json"), JSON.stringify([saved[1]]));
  const config = parseConfig({ workspace: join(dir, "ws") }, join(dir, "c.json"));
  const events = createEventHub();
  const agentEvents = createAgentEventHub();
  const supervisor = fakeSupervisor(paths);
  const activity = createSessionActivityTracker();
  let mgr: ReturnType<typeof createSessionManager>;
  const { contextUsage, claudeUsage } = wireContextUsage({ agentEvents, list: () => mgr.list(), publishContext: (name) => events.publish({ reason: "context", name }), configDir: cdir });
  mgr = createSessionManager({
    config, supervisor, events, log: () => {}, waitMs: 0,
    // claude・codex の session は会話の道。どちらも偽の実行 file にする（本物の claude を起こさない）。codex の app-server は偽の物（PATH 上の偽の codex は --version だけに応える）
    conversation: { claudePath: process.execPath, prefixArgs: [fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url))], codexPath: process.execPath, codexPrefixArgs: [fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url))] },
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    activity: (n, startedAt, running) => activity.get(n, startedAt, running),
    contextUsage: (n, now) => contextUsage.get(n, now),
  });
  // 購読の知らせ（GraphQL の subscription・session_brief・一覧はどれも sessions.list() を通る）
  const listed: number[] = [];
  events.subscribe(() => void listed.push(mgr.list().length));
  await mgr.restore();
  for (const n of ["c1", "x1"]) if (supervisor.status(n).state !== "connected") await supervisor.start(n);
  const names = () => mgr.list().map((s) => s.name).sort();
  const info = (n: string) => mgr.list().find((s) => s.name === n)!;

  // claude: statusLine
  const c = info("c1");
  assert.ok(c.startedAt);
  claudeUsage.applyStatusLine("c1", { context_window: { used_percentage: 12, total_input_tokens: 24_000, context_window_size: 200_000 } }, c.startedAt);
  assert.ok(info("c1").contextUsage, "statusLine の値が一覧に出る");
  // claude: 会話の記録
  const pdir = join(cdir, "projects", projectDirName(paths.c1));
  await mkdir(pdir, { recursive: true });
  await writeFile(join(pdir, "a.jsonl"), asst(5000) + "\n");
  await claudeUsage.poll();
  assert.ok(info("c1").contextUsage);
  // codex: 会話の記録（正規化 event）
  agentEvents.publish("x1", [{ type: "usage", at: Date.now(), usedTokens: 1000, windowTokens: 100_000, percent: 1 } as never]);
  assert.equal(info("x1").contextUsage?.usedTokens, 1000);
  assert.ok(listed.length > 0, "購読の知らせの中で一覧を作っても落ちない");
  assert.deepEqual(names(), ["c1", "x1"]);

  // 眠る → 起きる → リセッション（起動し直し）。codex は新しい会話の値が届くまで null、claude は従来どおり
  await mgr.sleep("x1");
  await mgr.wake("x1");
  assert.equal(info("x1").contextUsage, null);
  agentEvents.publish("x1", [{ type: "usage", at: Date.now(), usedTokens: 2000, windowTokens: 100_000, percent: 2 } as never]);
  assert.equal(info("x1").contextUsage?.usedTokens, 2000);
  await mgr.restartFresh("x1");
  assert.equal(info("x1").contextUsage, null);
  await mgr.restartFresh("c1");
  await appendFile(join(pdir, "a.jsonl"), "\n");
  await claudeUsage.poll();
  assert.deepEqual(names(), ["c1", "x1"]);
  // 会話の道の app-server の子 process を止める（残ると test の process が終わらない）
  for (const n of names()) await mgr.stop(n).catch(() => {});
}
