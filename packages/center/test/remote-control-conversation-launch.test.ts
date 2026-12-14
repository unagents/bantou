import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { claudeStreamOptsFromArgs } from "../src/agents/claude/launch.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";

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
  const s = claudeStreamOptsFromArgs(r.args);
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
