/**
 * W137: D1 で既定が会話の道になった後も、端末の道の test が見ていた性質を会話の道（conversationView:true）で守る。
 *   1. 起動元の鍵（BANTOU_CENTER_LAUNCHER_KEY）を会話の子 process（claude・codex）の env に渡さない
 *   2. mcpServers の設定の保存と、それが会話の session の起動（claude の --mcp-config・codex の mcp 設定）に載る
 * 持ち主の確認・リセッション・改名は conversation-launch-gate・conversation-resession-b13・session-rename-conversation が見ている。
 * 本物の claude・codex は起こさない（偽の claude に env を書かせる）。一時 dir は test の dir の中に作り、最後に消す。
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { LAUNCHER_KEY_ENV } from "../src/launcher.js";
import { createMcpSource } from "../src/mcp-source.js";
import { buildSessionMcp } from "../src/mcp-session.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { type SavedSession, type SessionManager } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { claudeStreamOptsOf } from "../src/agents/claude/launch.js";
import type { ClaudeLaunchOptions } from "../src/agents/launch-options.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-w137-"));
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

let n = 0;
/** daemon.ts と同じ配線（設定 file・mcpSource・mcpOf）で、本物の supervisor と SessionManager（会話の道）を作る。起動は偽の claude。 */
function rig() {
  const dir = join(ROOT, `r${++n}`);
  const out = join(dir, "argv.json");
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  assert.equal(config.conversationView, true);
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const source = createMcpSource(join(dir, "center-settings.json"), join(dir, "sessions.json"), log);
  let mgr: SessionManager;
  const sup = createRemoteControlSupervisor({
    config,
    log,
    spawnImpl: () => {
      throw new Error("端末の道の起動はしない");
    },
    memoryOf: (name) => mgr.memoryOf(name),
    mcpOf: (name) => buildSessionMcp(mgr.mcpConnections().data, { get: () => undefined }, name, { port: 7911 }),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  mgr = createSessionManager({
    config,
    supervisor: sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    mcpSource: source,
    log,
    waitMs: 0,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE], env: { FAKE_ARGV_OUT: out } },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
    await sup.shutdown();
  });
  return { mgr, sup, out, logs };
}

test("W137-1 起動元の鍵は会話の子 process（claude の stream）の env に渡らない（center の env に在っても）", async () => {
  const prev = process.env[LAUNCHER_KEY_ENV];
  process.env[LAUNCHER_KEY_ENV] = "k".repeat(32);
  try {
    const r = rig();
    await r.mgr.restore();
    await r.mgr.create({ name: "cv1" });
    assert.ok(r.mgr.conversationOf?.("cv1"), "会話の session で起きる（端末の道ではない）");
    await until(() => existsSync(r.out));
    const got = JSON.parse(readFileSync(r.out, "utf8")) as { env: { hasToken: boolean; hasLauncherKey: boolean } };
    assert.equal(got.env.hasToken, true, "session の token は渡る（この test が子の env を見ている証拠）");
    assert.equal(got.env.hasLauncherKey, false, "起動元の鍵は渡らない");
  } finally {
    if (prev === undefined) delete process.env[LAUNCHER_KEY_ENV];
    else process.env[LAUNCHER_KEY_ENV] = prev;
  }
});

test("W137-1 起動元の鍵は conversationLaunch の env（claude・codex の両方）に入らない", async () => {
  const prev = process.env[LAUNCHER_KEY_ENV];
  process.env[LAUNCHER_KEY_ENV] = "k".repeat(32);
  try {
    const r = rig();
    for (const agent of ["claude", "codex"] as const) {
      r.sup.add({ name: `l-${agent}`, path: join(ROOT, `l-${agent}`), spawn: "same-dir", permissionMode: "auto", autostart: false }, { wrapper: true, agent });
      const spec = await r.sup.conversationLaunch!(`l-${agent}`);
      assert.ok(spec.ok, spec.ok ? "" : spec.error);
      assert.equal(spec.env[LAUNCHER_KEY_ENV], undefined, agent);
      assert.equal(typeof spec.env.BANTOU_SESSION_TOKEN, "string", agent);
    }
  } finally {
    if (prev === undefined) delete process.env[LAUNCHER_KEY_ENV];
    else process.env[LAUNCHER_KEY_ENV] = prev;
  }
});

const STDIO = { command: "npx", args: ["-y", "@example/tools-mcp"], env: { TOOLS_KEY: "STDIO-ENV-VALUE" } };
const HTTP = { type: "http", url: "https://tools.example/mcp", headers: { Authorization: "Bearer HTTP-BEARER-VALUE", "X-Team": "t1" } };

test("W137-2 mcpServers: 共通と session ごとに保存でき、会話の起動の --mcp-config に載る（値は argv に出ず env の参照）", async () => {
  const r = rig();
  await r.mgr.restore();
  await r.mgr.updateCenterSettings({ mcpServers: { tools: STDIO } } as never);
  await r.mgr.create({ name: "pm1", settings: { mcpServers: { web: HTTP } } as never, start: false });
  await r.mgr.create({ name: "pm2", start: false });
  assert.deepEqual(r.mgr.getCenterSettings().settings, { mcpServers: { tools: STDIO } });
  assert.deepEqual(r.mgr.getSettings("pm1").settings, { mcpServers: { web: HTTP } });
  const l1 = await r.sup.conversationLaunch!("pm1");
  const l2 = await r.sup.conversationLaunch!("pm2");
  assert.ok(l1.ok && l2.ok);
  const m1 = (JSON.parse(claudeStreamOptsOf(l1.options as ClaudeLaunchOptions).mcpConfig!) as { mcpServers: Record<string, any> }).mcpServers;
  const m2 = (JSON.parse(claudeStreamOptsOf(l2.options as ClaudeLaunchOptions).mcpConfig!) as { mcpServers: Record<string, any> }).mcpServers;
  assert.ok(m1.tools && m1.web, "共通 + session ごと");
  assert.ok(m2.tools && !m2.web, "他の session には session ごとの server は載らない");
  assert.match(m1.tools.env.TOOLS_KEY, /^\$\{BANTOU_MCP_SECRET_\d+\}$/);
  assert.match(m1.web.headers.Authorization, /^\$\{BANTOU_MCP_SECRET_\d+\}$/);
  for (const v of ["STDIO-ENV-VALUE", "HTTP-BEARER-VALUE"]) assert.ok(!JSON.stringify(l1.args).includes(v), `argv に ${v} を出さない`);
  assert.ok(Object.values(l1.env).includes("Bearer HTTP-BEARER-VALUE"), "値は子の env にだけ渡る");
  assert.ok(!Object.values(l2.env).includes("Bearer HTTP-BEARER-VALUE"));
});
