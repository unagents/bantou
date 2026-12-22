import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClaudeLaunchOptions } from "../src/agents/launch-options.js";
import { buildTempLaunchOf, checkTempOptions, TEMP_MCP_TIMEOUT_MS, tempArgsOf, tempSettingsOf, TEMP_DISALLOWED_TOOLS } from "../src/temp/temp-launch.js";
import { checkTempArgs as legacyCheckTempArgs } from "./helpers/legacy-temp-oracle.js";
import { isTempKey, mainOf, tempKey } from "../src/temp/types.js";

const mcp = { mcpServers: { bantou: { type: "http", url: "http://x/mcp", headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", "X-Bantou-Session": "proj" } }, "bantou-messenger": { command: "m" }, memory: { command: "mem" }, wiki: { command: "w" } } };
const mainOptions: ClaudeLaunchOptions = {
  kind: "claude",
  permissionMode: "bypassPermissions",
  model: "opus",
  appendSystemPrompt: "利用者の指示",
  pluginDirs: ["/p1"],
  mcpConfig: mcp,
  settings: { permissions: { allow: ["Bash(*)"], defaultMode: "bypassPermissions" }, hooks: { x: 1 }, skipDangerousModePermissionPrompt: true },
};
const base = { session: "proj", main: { command: "claude", options: mainOptions, env: { BANTOU_SESSION_TOKEN: "main-tok", FOO: "1" } as NodeJS.ProcessEnv, cwd: "/w" }, subToken: "sub-tok", gate: { url: "http://127.0.0.1:1/g" }, claudeSessionId: "11111111-1111-4111-8111-111111111111" };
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

test("main の option から、外す物・足す物が正しい（argv は最後に 1 回だけ作る）", () => {
  const before = JSON.stringify(mainOptions);
  const r = buildTempLaunchOf(base);
  const a = tempArgsOf(r.options);
  assert.deepEqual(checkTempOptions(r.options), []);
  assert.deepEqual(legacyCheckTempArgs(a), [], "旧い argv の検査でも通る");
  assert.ok(!a.includes("--resume") && !a.includes("--continue"));
  assert.equal(val(a, "--session-id"), base.claudeSessionId);
  assert.equal(r.claudeSessionId, base.claudeSessionId);
  assert.equal(val(a, "--permission-mode"), "default");
  assert.equal(val(a, "--permission-prompt-tool"), "stdio");
  assert.ok(a.includes("--no-session-persistence"));
  for (const t of TEMP_DISALLOWED_TOOLS) assert.ok(a.includes(t));
  assert.equal(val(a, "--model"), "opus");
  assert.equal(val(a, "--plugin-dir"), "/p1");
  const sp = val(a, "--append-system-prompt");
  assert.ok(sp.startsWith("利用者の指示") && sp.includes("一時チャット") && sp.includes("main_conversation"));
  assert.equal(r.cwd, "/w");
  assert.equal(r.env.BANTOU_SESSION_TOKEN, "sub-tok");
  assert.equal(r.env.FOO, "1");
  assert.equal(JSON.stringify(mainOptions), before, "main の option は書き換えない（sub の直しが main に漏れない）");
});

test("settings: allow 規則・defaultMode・bypass の道が残らない。hooks は残る。argv の --settings も同じ", () => {
  const r = buildTempLaunchOf(base);
  const s = r.options.settings as { permissions: Record<string, unknown>; hooks: { x: number; PreToolUse: { matcher: string }[] }; [k: string]: unknown };
  assert.equal(s.permissions.allow, undefined);
  assert.equal(s.permissions.defaultMode, undefined);
  assert.equal(s.permissions.disableBypassPermissionsMode, "disable");
  assert.equal(s.skipDangerousModePermissionPrompt, undefined);
  assert.equal(s.hooks.x, 1);
  assert.equal(s.hooks.PreToolUse[0].matcher, "*");
  assert.equal(s.disableAllHooks, false);
  assert.deepEqual(JSON.parse(val(tempArgsOf(r.options), "--settings")), s);
  // main に settings が無く、関門も無ければ sub にも settings は付かない（型付きの道では「JSON でない --settings」は入力として存在しない）
  const bare = buildTempLaunchOf({ session: base.session, subToken: base.subToken, claudeSessionId: base.claudeSessionId, main: { ...base.main, options: { ...mainOptions, settings: null } } });
  assert.equal(bare.options.settings, undefined);
  assert.ok(!tempArgsOf(bare.options).includes("--settings"));
});

test("MCP: messenger を外し、bantou は env の token 参照。memory・利用者の MCP は残る", () => {
  const r = buildTempLaunchOf(base);
  const c = r.options.mcpConfig as { mcpServers: Record<string, { headers: Record<string, string> }> };
  assert.deepEqual(Object.keys(c.mcpServers).sort(), ["bantou", "memory", "wiki"]);
  assert.equal(c.mcpServers.bantou.headers.Authorization, "Bearer ${BANTOU_SESSION_TOKEN}");
  assert.ok(!JSON.stringify(c).includes("sub-tok"));
  assert.deepEqual(JSON.parse(val(tempArgsOf(r.options), "--mcp-config")), c);
});

test("MCP の接続を待つ上限は短くする。利用者がもっと短くしていればその値", () => {
  const ms = (v?: string) => buildTempLaunchOf({ ...base, main: { ...base.main, env: { ...base.main.env, ...(v === undefined ? {} : { MCP_TIMEOUT: v }) } } }).env.MCP_TIMEOUT;
  assert.deepEqual([ms(), ms("60000"), ms("3000"), ms("x")], [String(TEMP_MCP_TIMEOUT_MS), String(TEMP_MCP_TIMEOUT_MS), "3000", String(TEMP_MCP_TIMEOUT_MS)]);
});

test("main の permissionMode が何でも sub は default の 1 つだけ。option の外の物（resume・prompt・allowedTools）は argv に出ない。危ない env は残らない", () => {
  for (const pm of ["bypassPermissions", "acceptEdits", "auto", "plan", "default"]) {
    // 型の外の field を紛れ込ませても、sub の option に写らない（旧 argv 実装では --resume・-- <指示>・--allowedTools を外していた物の、型付きの道での等価）
    const options = { ...mainOptions, permissionMode: pm, model: "sonnet", resume: "old-id", prompt: "起動の指示", allowedTools: ["Bash"], dangerouslySkipPermissions: true } as ClaudeLaunchOptions;
    const r = buildTempLaunchOf({ ...base, main: { ...base.main, options, env: { CLAUDE_CODE_DANGEROUSLY_SKIP_PERMISSIONS: "1", IS_SANDBOX: "1", BANTOU_MESSENGER_NAME: "cap", PERMISSION_MODE: "auto", KEEP: "k" } } });
    const a = tempArgsOf(r.options);
    assert.deepEqual(checkTempOptions(r.options), [], pm);
    assert.deepEqual(legacyCheckTempArgs(a), [], pm);
    for (const bad of ["acceptEdits", "auto", "bypassPermissions", "plan", "起動の指示", "old-id", "Bash", "--resume", "--allowedTools", "--dangerously-skip-permissions"]) assert.ok(!a.includes(bad), `${pm}: ${bad}`);
    assert.equal(a.filter((x) => x === "--permission-mode").length, 1);
    assert.equal(val(a, "--permission-mode"), "default");
    assert.equal(a.filter((x) => x === "--session-id").length, 1);
    assert.equal(val(a, "--model"), "sonnet");
    assert.deepEqual(Object.keys(r.env).sort(), ["BANTOU_SESSION_TOKEN", "BANTOU_TEMP_GATE_KEY", "BANTOU_TEMP_GATE_URL", "KEEP", "MCP_TIMEOUT"], pm);
  }
});

test("checkTempOptions は危ない形を見つける（最後の型付き option の受理の検査。argv は読み直さない）", () => {
  const ok = buildTempLaunchOf(base).options;
  assert.deepEqual(checkTempOptions(ok), []);
  assert.ok(checkTempOptions({ ...ok, disallowedTools: ["Edit", "Write"] }).includes("disallowed:NotebookEdit"));
  assert.ok(checkTempOptions({ ...ok, permissionMode: "auto" as never }).includes("--permission-mode"));
  const { settings: _dropped, ...noSettings } = ok;
  assert.ok(checkTempOptions(noSettings).includes("gate-hook"));
  assert.ok(checkTempOptions({ ...ok, settings: { ...ok.settings, disableAllHooks: true } }).includes("gate-hook"));
  // 旧検査が argv で見ていた旗（--dangerously-skip-permissions・--resume・--allowedTools・重複した --permission-mode など）は、
  // option に載せる field が無いので argv に出ない。旧検査そのもの（試験専用 oracle）で確かめる
  assert.deepEqual(legacyCheckTempArgs(tempArgsOf(ok)), []);
  assert.ok(legacyCheckTempArgs(["--dangerously-skip-permissions"]).length > 0, "oracle 自体が危ない形を見つける");
});

test("main の session 名に # が在れば拒否", () => {
  assert.throws(() => buildTempLaunchOf({ ...base, session: "a#temp" }));
});

test("env: main の秘密は残らない。認証・PATH・HOME・proxy は残る。BANTOU_* は mcp-config が参照する物と関門だけ", () => {
  const l = buildTempLaunchOf({
    session: "m",
    subToken: "SUBTOK",
    gate: { url: "http://127.0.0.1:1/temp-gate", command: ["x", "gate-hook"] },
    main: {
      command: "claude",
      cwd: "/p",
      options: { kind: "claude", permissionMode: "default", mcpConfig: { mcpServers: { memory: { type: "http", url: "http://x", headers: { Authorization: "Bearer ${BANTOU_MEMORY_SECRET_a}" } } } }, settings: null },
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
  assert.ok(!JSON.stringify(tempArgsOf(l.options)).includes("SUBTOK"));
  assert.ok(!JSON.stringify(l.options).includes("SUBTOK"));
});

test("settings の env の BANTOU_TEMP_GATE_URL は関門の値に固定される", () => {
  const st = tempSettingsOf({ env: { BANTOU_TEMP_GATE_URL: "http://evil", BANTOU_X: "1", FOO: "2" } }, { url: "http://127.0.0.1:1/temp-gate", command: ["x"] }, "m") as { env: Record<string, string> };
  assert.equal(st.env.BANTOU_TEMP_GATE_URL, "http://127.0.0.1:1/temp-gate");
  assert.equal(st.env.BANTOU_X, undefined);
  assert.equal(st.env.FOO, "2");
});
