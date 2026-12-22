import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { claudeStreamOptsOf } from "../src/agents/claude/launch.js";
import type { ClaudeLaunchOptions } from "../src/agents/launch-options.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { CLAUDE_PARENT_SESSION_ENV_NAMES } from "../src/agents/claude/parent-env.js";
import { buildSessionMcp } from "../src/mcp-session.js";
import type { ConnectionsData } from "../src/mcp-connections.js";

// B11b: conversationLaunch は本物の adapter（claude の buildLaunch）を通し、TUI と同じ起動の中身を返す（起動はしない）
test("conversationLaunch: 名前つきの agent の実行 file・CLAUDE_CONFIG_DIR・model・mcp-config が入り、stream に渡す形に statusLine と --remote-control が入らない", async () => {
  const cfg = parseConfig({ remoteControl: { claude: "fake-claude", model: "opus-x" }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
  let spawned = 0;
  const tokens = createSessionTokens();
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl: () => {
      spawned++;
      throw new Error("起こさない");
    },
    wrapper: { core: createCore(), tokens, path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const project: ProjectConfig = { name: "cv1", path: "/nonexistent/ws/cv1", spawn: "same-dir", permissionMode: "auto", autostart: false };
  const home = "/nonexistent/agent-homes/a-1";
  sup.add(project, { wrapper: true, namedResolve: () => ({ executable: "/opt/named/claude", env: { CLAUDE_CONFIG_DIR: home } }) });
  assert.ok(sup.conversationLaunch);
  const r = await sup.conversationLaunch("cv1");
  assert.equal(spawned, 0);
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.equal(r.command, "/opt/named/claude");
  assert.equal(r.cwd, project.path);
  assert.equal(r.env.CLAUDE_CONFIG_DIR, home);
  // token は入っている事だけを見る（値は出さない）
  assert.equal(typeof r.env.BANTOU_SESSION_TOKEN, "string");
  assert.ok((r.env.BANTOU_SESSION_TOKEN ?? "").length > 0);
  const s = claudeStreamOptsOf(r.options as ClaudeLaunchOptions);
  assert.equal(s.model, "opus-x");
  assert.equal(s.permissionMode, "auto");
  assert.ok(s.mcpConfig);
  assert.ok(Object.keys((JSON.parse(s.mcpConfig) as { mcpServers: Record<string, unknown> }).mcpServers).length > 0);
  if (s.settings) assert.equal("statusLine" in (JSON.parse(s.settings) as Record<string, unknown>), false);
  assert.equal(JSON.stringify(s).includes("--remote-control"), false);
  assert.equal(JSON.stringify(s).includes("statusLine"), false);
  // 引けない agent は組まない
  sup.add({ ...project, name: "cv2", path: "/nonexistent/ws/cv2" }, { wrapper: true, namedResolve: () => ({ error: "agent が無い" }) });
  const bad = await sup.conversationLaunch("cv2");
  assert.deepEqual(bad, { ok: false, error: "agent が無い" });
});

// 端末の golden（env・--mcp-config・--settings）を消した代わりに、会話の道の起動でも要る性質をここで確かめる
test("conversationLaunch: 親 session の env と古い token は渡さず、鍵の実値は引数に出ず、memory・利用者の MCP が --mcp-config に入り、--settings に statusLine が無い", async () => {
  const SECRETS = ["FAKE-MEM-BEARER", "FAKE-ENV-SECRET", "FAKE-API-SECRET"];
  const saved: Record<string, string | undefined> = {};
  const inject: Record<string, string> = { PASSTHRU_PLAIN: "plain", TMUX: "/tmp/tmux-0/default,1,0", AGENT_MESSENGER_NAME: "inherited-name", BANTOU_SESSION_TOKEN: "stale-inherited-token", BANTOU_MEMORY_TOKEN: "FAKE-API-SECRET" };
  for (const n of CLAUDE_PARENT_SESSION_ENV_NAMES) inject[n] = "parent";
  for (const [k, v] of Object.entries(inject)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const cfg = parseConfig({ remoteControl: { claude: "fake-claude" }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
    const conns: ConnectionsData = { version: 1, common: { std: { type: "stdio", command: "echo", args: ["x"], env: { SECRET_ENV: "FAKE-ENV-SECRET" } } }, sessions: {} };
    const memory = { type: "http", url: "https://memory.example/mcp", headers: { Authorization: "Bearer FAKE-MEM-BEARER" } };
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl: () => {
        throw new Error("起こさない");
      },
      memoryOf: () => memory,
      mcpOf: (name: string) => buildSessionMcp(conns, { get: () => undefined } as never, name, { port: 7911 }),
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
    });
    sup.add({ name: "cv3", path: "/nonexistent/ws/cv3", spawn: "same-dir", permissionMode: "plan", autostart: false }, { wrapper: true });
    const r = await sup.conversationLaunch!("cv3");
    assert.ok(r.ok, r.ok ? "" : r.error);
    assert.equal(r.env.PASSTHRU_PLAIN, "plain");
    for (const n of CLAUDE_PARENT_SESSION_ENV_NAMES) assert.equal(n in r.env, false, n);
    assert.equal("TMUX" in r.env, false);
    assert.notEqual(r.env.BANTOU_SESSION_TOKEN, "stale-inherited-token");
    assert.ok((r.env.BANTOU_SESSION_TOKEN ?? "").length > 0);
    const argv = r.args.join("\0");
    for (const s of SECRETS) assert.ok(!argv.includes(s), s);
    assert.ok(!argv.includes(r.env.BANTOU_SESSION_TOKEN ?? "\0"));
    const s = claudeStreamOptsOf(r.options as ClaudeLaunchOptions);
    const servers = Object.keys((JSON.parse(s.mcpConfig!) as { mcpServers: Record<string, unknown> }).mcpServers);
    assert.ok(servers.includes("bantou"), servers.join(","));
    assert.ok(servers.length >= 3, servers.join(","));
    assert.equal(s.permissionMode, "plan");
    if (s.settings) assert.equal("statusLine" in (JSON.parse(s.settings) as Record<string, unknown>), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// 端末の道の remote-control.test が見ていた PATH の性質を、会話の起動でも確かめる（center の PATH 補完 = process.env.PATH を引き継ぐ。config の env.PATH が優先）
test("conversationLaunch: env.PATH は center の補完済みの PATH（追加 dir 入り）を引き継ぎ、config の env.PATH（project.env > remoteControl.env）が優先される", async () => {
  const saved = process.env.PATH;
  try {
    process.env.PATH = "/opt/homebrew/bin:/Users/u/.bun/bin:/usr/bin:/bin";
    const cfg = parseConfig({ remoteControl: { claude: "fake-claude", env: { PATH: "/rc/bin" } }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
    const sup = createRemoteControlSupervisor({
      config: cfg,
      log: () => {},
      spawnImpl: () => {
        throw new Error("起こさない");
      },
      wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null },
    });
    const base: ProjectConfig = { name: "p1", path: "/nonexistent/ws/p1", spawn: "same-dir", permissionMode: "auto", autostart: false };
    sup.add(base, { wrapper: true });
    sup.add({ ...base, name: "p2", path: "/nonexistent/ws/p2", env: { PATH: "/proj/bin" } }, { wrapper: true });
    const a = await sup.conversationLaunch!("p1");
    const b = await sup.conversationLaunch!("p2");
    assert.ok(a.ok && b.ok);
    assert.equal(a.env.PATH, "/rc/bin");
    assert.equal(b.env.PATH, "/proj/bin");
    // config に PATH が無ければ、補完済みの process.env.PATH がそのまま入る
    const cfg2 = parseConfig({ remoteControl: { claude: "fake-claude" }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
    const sup2 = createRemoteControlSupervisor({ config: cfg2, log: () => {}, spawnImpl: () => { throw new Error("起こさない"); }, wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => null } });
    sup2.add(base, { wrapper: true });
    const c = await sup2.conversationLaunch!("p1");
    assert.ok(c.ok);
    assert.equal(c.env.PATH, "/opt/homebrew/bin:/Users/u/.bun/bin:/usr/bin:/bin");
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
});

// #11: 定義の削除の引き継ぎで種類・設定が替わった登録は、次の起動から新しい種類で組む
test("setAgent: 登録の種類と設定を替えると、次の conversationLaunch が新しい部品・モデルで組む", async () => {
  const cfg = parseConfig({ remoteControl: { claude: "fake-claude" }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl: () => { throw new Error("起こさない"); },
    executables: { codex: { path: "/opt/fake/codex", source: "config" } } as never,
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  sup.add({ name: "sw", path: "/nonexistent/ws/sw", spawn: "same-dir", permissionMode: "auto", autostart: false }, { wrapper: true, agentConfig: { model: "opus" } });
  const before = await sup.conversationLaunch!("sw");
  assert.ok(before.ok && before.command === "fake-claude" && before.args.includes("opus"), JSON.stringify(before.ok ? before.command : before));
  sup.setAgent!("sw", "codex", { model: "gpt-user" });
  const after = await sup.conversationLaunch!("sw");
  assert.ok(after.ok, after.ok ? "" : after.error);
  assert.equal(after.command, "/opt/fake/codex");
  assert.ok(after.args.some((a) => a.includes("gpt-user")) && !after.args.includes("opus"), "モデル");
  assert.equal(sup.effectiveModel!("sw"), "gpt-user");
  assert.throws(() => sup.setAgent!("none", "codex", undefined));
});
