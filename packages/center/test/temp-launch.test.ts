import assert from "node:assert/strict";
import { test } from "node:test";
import { buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { buildTempLaunch, checkTempArgs, TEMP_MCP_TIMEOUT_MS, tempSettings, TEMP_DISALLOWED_TOOLS } from "../src/temp/temp-launch.js";
import { isTempKey, mainOf, tempKey } from "../src/temp/types.js";

const mcp = JSON.stringify({ mcpServers: { bantou: { type: "http", url: "http://x/mcp", headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", "X-Bantou-Session": "proj" } }, "bantou-messenger": { command: "m" }, memory: { command: "mem" }, wiki: { command: "w" } } });
const mainArgs = buildClaudeStreamArgs({ resume: "old-id", permissionMode: "bypassPermissions", model: "opus", appendSystemPrompt: "利用者の指示", pluginDirs: ["/p1"], mcpConfig: mcp, settings: JSON.stringify({ permissions: { allow: ["Bash(*)"], defaultMode: "bypassPermissions" }, hooks: { x: 1 }, skipDangerousModePermissionPrompt: true }) });
const base = { session: "proj", main: { command: "claude", args: mainArgs, env: { BANTOU_SESSION_TOKEN: "main-tok", FOO: "1" } as NodeJS.ProcessEnv, cwd: "/w" }, subToken: "sub-tok", gate: { url: "http://127.0.0.1:1/g" }, claudeSessionId: "11111111-1111-4111-8111-111111111111" };
const val = (a: string[], f: string) => a[a.indexOf(f) + 1];

test("鍵: tempKey / isTempKey / mainOf", () => {
  assert.equal(tempKey("a"), "a#temp");
  assert.equal(isTempKey("a#temp"), true);
  assert.equal(isTempKey("#temp"), false);
  assert.equal(isTempKey("a"), false);
  assert.equal(isTempKey("a#b#temp"), false);
  assert.equal(mainOf("a#temp"), "a");
  assert.equal(mainOf("a"), undefined);
});

test("main の引数から、外す物・足す物が正しい", () => {
  const r = buildTempLaunch(base);
  assert.equal(checkTempArgs(r.args).length, 0);
  assert.ok(!r.args.includes("--resume") && !r.args.includes("old-id"));
  assert.equal(val(r.args, "--session-id"), base.claudeSessionId);
  assert.equal(val(r.args, "--permission-mode"), "default");
  assert.equal(val(r.args, "--permission-prompt-tool"), "stdio");
  assert.ok(r.args.includes("--no-session-persistence"));
  for (const t of TEMP_DISALLOWED_TOOLS) assert.ok(r.args.includes(t));
  assert.equal(val(r.args, "--model"), "opus");
  assert.equal(val(r.args, "--plugin-dir"), "/p1");
  const sp = val(r.args, "--append-system-prompt");
  assert.ok(sp.startsWith("利用者の指示") && sp.includes("一時チャット") && sp.includes("main_conversation"));
  assert.equal(r.cwd, "/w");
  assert.equal(r.env.BANTOU_SESSION_TOKEN, "sub-tok");
  assert.equal(r.env.FOO, "1");
});

test("settings: allow 規則・defaultMode・bypass の道が残らない。hooks は残る", () => {
  const s = JSON.parse(val(buildTempLaunch(base).args, "--settings"));
  assert.equal(s.permissions.allow, undefined);
  assert.equal(s.permissions.defaultMode, undefined);
  assert.equal(s.permissions.disableBypassPermissionsMode, "disable");
  assert.equal(s.skipDangerousModePermissionPrompt, undefined);
  assert.equal(s.hooks.x, 1);
  assert.equal(s.hooks.PreToolUse[0].matcher, "*");
  assert.equal(s.disableAllHooks, false);
  assert.equal(tempSettings("/path/file.json"), undefined);
});

test("MCP: messenger を外し、bantou は env の token 参照。memory・利用者の MCP は残る", () => {
  const c = JSON.parse(val(buildTempLaunch(base).args, "--mcp-config"));
  assert.deepEqual(Object.keys(c.mcpServers).sort(), ["bantou", "memory", "wiki"]);
  assert.equal(c.mcpServers.bantou.headers.Authorization, "Bearer ${BANTOU_SESSION_TOKEN}");
  assert.ok(!JSON.stringify(c).includes("sub-tok"));
});

test("MCP の接続を待つ上限は短くする。利用者がもっと短くしていればその値", () => {
  const ms = (v?: string) => buildTempLaunch({ ...base, main: { ...base.main, env: { ...base.main.env, ...(v === undefined ? {} : { MCP_TIMEOUT: v }) } } }).env.MCP_TIMEOUT;
  assert.deepEqual([ms(), ms("60000"), ms("3000"), ms("x")], [String(TEMP_MCP_TIMEOUT_MS), String(TEMP_MCP_TIMEOUT_MS), "3000", String(TEMP_MCP_TIMEOUT_MS)]);
});

test("危ない引数が重複・=形・TUI の形・env で入っても残らない", () => {
  const evil = ["--dangerously-skip-permissions", "--permission-mode=bypassPermissions", "--permission-mode", "acceptEdits", "--permission-mode", "auto", "--allow-dangerously-skip-permissions", "--allowedTools", "Bash", "Edit", "--allowed-tools=Bash", "--continue", "--resume=x", "-r", "y", "--session-id", "zzz", "--fork-session", "--remote-control", "cap-name", "--rc", "--name", "n", "--permission-prompt-tool", "none", "--disallowedTools", "Foo", "--", "起動の指示"];
  const r = buildTempLaunch({ ...base, main: { ...base.main, args: ["--model", "sonnet", ...evil], env: { CLAUDE_CODE_DANGEROUSLY_SKIP_PERMISSIONS: "1", IS_SANDBOX: "1", BANTOU_MESSENGER_NAME: "cap", PERMISSION_MODE: "auto", KEEP: "k" } } });
  assert.deepEqual(checkTempArgs(r.args), []);
  assert.ok(!r.args.includes("acceptEdits") && !r.args.includes("auto") && !r.args.includes("bypassPermissions") && !r.args.includes("起動の指示") && !r.args.includes("zzz"));
  assert.equal(r.args.filter((x) => x === "--permission-mode").length, 1);
  assert.ok(r.args.includes("Foo"), "利用者の禁止は残る");
  assert.ok(!r.args.includes("Bash"));
  assert.equal(r.args.filter((x) => x === "--session-id").length, 1);
  assert.deepEqual(Object.keys(r.env).sort(), ["BANTOU_SESSION_TOKEN", "BANTOU_TEMP_GATE_KEY", "BANTOU_TEMP_GATE_URL", "KEEP", "MCP_TIMEOUT"]);
  assert.equal(val(r.args, "--model"), "sonnet");
});

test("checkTempArgs は危ない形を見つける", () => {
  assert.ok(checkTempArgs(["--dangerously-skip-permissions"]).length > 0);
  assert.ok(checkTempArgs(["--permission-mode", "default", "--permission-prompt-tool", "stdio", "--disallowedTools", "Edit", "Write"]).includes("disallowed:NotebookEdit"));
  assert.ok(checkTempArgs(["--permission-mode", "default", "--permission-mode", "auto", "--permission-prompt-tool", "stdio"]).includes("--permission-mode"));
});

test("main の session 名に # が在れば拒否", () => {
  assert.throws(() => buildTempLaunch({ ...base, session: "a#temp" }));
});

test("env: main の秘密は残らない。認証・PATH・HOME・proxy は残る。BANTOU_* は mcp-config が参照する物と関門だけ", async () => {
  const { buildTempLaunch } = await import("../src/temp/temp-launch.js");
  const l = buildTempLaunch({
    session: "m",
    subToken: "SUBTOK",
    gate: { url: "http://127.0.0.1:1/temp-gate", command: ["x", "gate-hook"] },
    main: {
      command: "claude",
      cwd: "/p",
      args: ["--mcp-config", JSON.stringify({ mcpServers: { memory: { type: "http", url: "http://x", headers: { Authorization: "Bearer ${BANTOU_MEMORY_SECRET_a}" } } } })],
      env: { PATH: "/bin", HOME: "/h", HTTPS_PROXY: "http://p", ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "o", BANTOU_SERVER_KEY: "s", BANTOU_SESSION_TOKEN: "main", BANTOU_MEMORY_SECRET_a: "m", GITHUB_TOKEN: "g", DB_PASSWORD: "d", MY_SECRET: "x" },
    },
  });
  assert.equal(l.env.BANTOU_SERVER_KEY, undefined);
  assert.equal(l.env.GITHUB_TOKEN, undefined);
  assert.equal(l.env.DB_PASSWORD, undefined);
  assert.equal(l.env.MY_SECRET, undefined);
  assert.equal(l.env.BANTOU_SESSION_TOKEN, "SUBTOK");
  assert.equal(l.env.BANTOU_MEMORY_SECRET_a, "m");
  for (const k of ["PATH", "HOME", "HTTPS_PROXY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.ok(l.env[k], k);
  assert.ok(!JSON.stringify(l.args).includes("SUBTOK"));
});

test("--settings の env の BANTOU_TEMP_GATE_URL は関門の値に固定される", async () => {
  const { tempSettings } = await import("../src/temp/temp-launch.js");
  const st = JSON.parse(tempSettings(JSON.stringify({ env: { BANTOU_TEMP_GATE_URL: "http://evil", BANTOU_X: "1", FOO: "2" } }), { url: "http://127.0.0.1:1/temp-gate", command: ["x"] }, "m") as string);
  assert.equal(st.env.BANTOU_TEMP_GATE_URL, "http://127.0.0.1:1/temp-gate");
  assert.equal(st.env.BANTOU_X, undefined);
  assert.equal(st.env.FOO, "2");
});
