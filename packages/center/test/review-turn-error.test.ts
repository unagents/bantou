/**
 * review の turn が error（usage-limit 等）で終わった時、その種類が利用者に見える事（会話の道）。
 * 橋が turn-ended に errorClass を付け、sessions が一覧の lastError に種類の名前だけを出す（次の user_message で消える）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import type { AgentEvent } from "../src/agents/types.js";

test("会話の道: turn が usage-limit の error で終わると、turn-ended に errorClass: usage-limit が付く", () => {
  const seen: AgentEvent[] = [];
  const b = createConversationAgentEvents({ publish: (evs: AgentEvent[]) => void seen.push(...evs) });
  b.onEvent({ kind: "turn_end", result: "error", reason: "usage_limit_exceeded", at: 1 } as never);
  const ended = seen.find((e) => e.type === "turn-ended") as { errorClass?: string } | undefined;
  assert.equal(ended?.errorClass, "usage-limit");
});

// ---- session の一覧（lastError）と「changed」の知らせ（会話の道。本物の supervisor + 偽の stream の claude） ----
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createEventHub } from "../src/events.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-turnerr-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};

test("会話の道: turn が usage-limit で終わると一覧の lastError に種類が出て changed が届き、次の発言で消える（接続・状態の変化でも changed が届く）", async () => {
  const dir = join(ROOT, "r1");
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const log = () => {};
  const hub = createEventHub();
  const seen: { reason: string; name?: string }[] = [];
  hub.subscribe?.((e: { reason: string; name?: string }) => void seen.push(e));
  const sup = createRemoteControlSupervisor({
    config, log,
    spawnImpl: () => { throw new Error("端末の道の起動はしない"); },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const mgr = createSessionManager({
    config, supervisor: sup, events: hub,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log, waitMs: 0,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: {} },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => { for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {}); await sup.shutdown(); });
  const info = () => mgr.list().find((s) => s.name === "te1");
  await mgr.create({ name: "te1" });
  await until(() => info()?.state === "connected");
  assert.equal(seen.some((e) => e.reason === "changed" && e.name === "te1"), true, "繋がった時に changed が届く");
  assert.equal(info()?.lastError, undefined);
  const before = seen.length;
  mgr.conversationOf?.("te1")?.supervisor?.send("usage-limit");
  await until(() => info()?.lastError !== undefined);
  assert.match(info()?.lastError ?? "", /usage-limit/);
  assert.doesNotMatch(info()?.lastError ?? "", /https?:\/\//);
  assert.equal(seen.slice(before).some((e) => e.reason === "changed" && e.name === "te1"), true, "error で changed が届く");
  mgr.conversationOf?.("te1")?.supervisor?.send("hello");
  await until(() => info()?.lastError === undefined);
});
