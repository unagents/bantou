import test from "node:test";
import assert from "node:assert/strict";
import { buildClaudeArgs, buildClaudeStreamArgs } from "../src/agents/claude/launch.js";
import { claudeStreamOptsFromArgs } from "./helpers/legacy-argv-oracle.js";
import type { ClaudeLaunchOptions } from "../src/agents/launch-options.js";
import { buildTempLaunchOf, tempArgsOf, tempExtraArgsOf, checkTempOptions } from "../src/temp/temp-launch.js";
import { SANDBOX_NOTE } from "../src/temp/temp-sandbox.js";
import * as legacy from "./helpers/legacy-temp-oracle.js";

const session = "parity-main";
const key = `${session}#temp`;
const id = "12600000-0000-4000-8000-000000000001";
const gate = { url: "http://127.0.0.1:126/temp-gate", command: ["center"] };
const versions = [undefined, null, "2.1.1", "2.1.347"] as const;
const timeouts = [undefined, "0", "-1", "nonsense", "2000", "8000", "90000"];
const settingsCases: (Record<string, unknown> | null)[] = [
  null,
  {},
  {
    permissions: { allow: ["Bash(*)", "Read(*)"], defaultMode: "bypassPermissions", deny: ["Read(secret)"], additionalDirectories: ["/ref"] },
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "'center' 'hook' '--url' 'http://localhost/sessions/parity-main/hook'" }, { type: "command", command: "user-stop" }] }],
      PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "user-pre" }] }],
    },
    statusLine: { type: "command", command: "main-status" },
    env: { BANTOU_X: "remove", bantou_other: "remove", KEEP: "keep", TMPDIR: "/evil" },
    allowManagedHooksOnly: true,
    disableAllHooks: true,
    disableSkillShellExecution: false,
    skipDangerousModePermissionPrompt: true,
    sandbox: { enabled: true, other: 1 },
  },
  { permissions: null, hooks: null, statusLine: null, env: null, allowManagedHooksOnly: null },
  { permissions: { allow: undefined, defaultMode: undefined, deny: undefined }, hooks: undefined, env: { UNUSED: undefined }, unused: undefined },
];
const mcpCases: (Record<string, unknown> | null)[] = [
  null,
  {},
  { mcpServers: { "bantou-messenger": { command: "messenger" }, bantou: { type: "http", url: "http://localhost/mcp", headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", KEEP: "keep" } }, user: { command: "user-mcp", env: { TOKEN: "${USER_SECRET}", ALT: "$OTHER_SECRET" } } } },
  { mcpServers: { messenger: {}, bantou: { type: "http", url: "http://localhost/mcp" }, user: { command: "user-mcp" } } },
  { mcpServers: null, unused: undefined },
];

function normalized(args: readonly string[]): unknown[] {
  return args.map((a, i) => args[i - 1] === "--settings" || args[i - 1] === "--mcp-config" ? JSON.parse(a) : a);
}

// 鍵順も含む argv 全体の一致と、JSON としての意味の一致を別々に検査する。
function sameArgs(actual: string[], expected: string[], context: string): void {
  assert.deepEqual(normalized(actual), normalized(expected), `${context}: JSON semantic parity`);
  assert.deepEqual(actual, expected, `${context}: exact argv / JSON key order parity`);
}

for (let index = 0; index < settingsCases.length * mcpCases.length; index++) {
  for (const wrapped of [false, true]) for (const withGate of [false, true]) for (const claudeVersion of versions) {
    const label = `fixture=${index},gate=${withGate},wrapped=${wrapped},version=${String(claudeVersion)}`;
    test(`temp launch options parity: ${label}`, () => {
      const options: ClaudeLaunchOptions = {
        kind: "claude", permissionMode: index % 2 ? "bypassPermissions" : "default",
        settings: structuredClone(settingsCases[index % settingsCases.length]!),
        mcpConfig: structuredClone(mcpCases[Math.floor(index / settingsCases.length)]!),
        ...(index % 2 ? { model: "opus", appendSystemPrompt: "main instructions", pluginDirs: ["/plugins/ready", "/plugins/dropped"] } : {}),
      };
      const snapshot = structuredClone(options);
      const timeout = timeouts[index % timeouts.length];
      const env: NodeJS.ProcessEnv = {
        PATH: "/usr/bin", HOME: "/home/test", KEEP: "ordinary-marker",
        BANTOU_SESSION_TOKEN: "main-token-marker", PRIVATE_KEY: "private-marker",
        USER_SECRET: "user-secret-marker", OTHER_SECRET: "other-secret-marker",
        ANTHROPIC_API_KEY: "auth-marker", HTTPS_PROXY: "proxy-marker",
        CLAUDE_CODE_DANGEROUSLY_SKIP_PERMISSIONS: "danger-marker", IS_SANDBOX: "sandbox-marker",
        ...(timeout === undefined ? {} : { MCP_TIMEOUT: timeout }),
      };
      const main = { command: "/test/claude", cwd: "/work", env, options };
      const common = { session, subToken: "sub-token-marker", claudeSessionId: id, wrapped, ...(withGate ? { gate } : {}), ...(claudeVersion === undefined ? {} : { claudeVersion }) };
      const typed = buildTempLaunchOf({ ...common, main });
      const tui = buildClaudeArgs({ name: session, permissionMode: options.permissionMode, resume: true, prompt: "initial prompt must not reach temp", model: options.model, appendSystemPrompt: options.appendSystemPrompt, pluginDirs: options.pluginDirs, settings: options.settings ? JSON.stringify(options.settings) : null, mcpConfig: options.mcpConfig ? JSON.stringify(options.mcpConfig) : null });
      const stream = buildClaudeStreamArgs({ ...claudeStreamOptsFromArgs(tui), resume: "old-session" });
      // 本番で temp に渡っていたのは TUI の argv（基点 remote-control.ts の conversationLaunch → plan.args）で、gate は常に付く（基点 temp-chats.ts:206）。
      // 空の settings（{}）は本物の組み立てが出さない（agents/claude/launch.ts: 空なら null）。stream の argv は読み直しで空の settings を落とすので、
      // 「空の settings・gate 無し・stream」の組だけは旧い道が --settings を出さない。本番に無い入力の既知の差として、ここで明示して固定する。
      const emptySettings = options.settings !== null && JSON.stringify((({ statusLine: _s, ...rest }) => rest)(options.settings)) === "{}";
      for (const [mode, args] of [["tui", tui], ["stream", stream]] as const) {
        if (mode === "stream" && emptySettings && !withGate) {
          assert.ok(!legacy.buildTempLaunch({ ...common, main: { ...main, args } }).args.includes("--settings"), "旧: stream の argv は空の settings を落とす");
          assert.ok(tempArgsOf(typed.options).includes("--settings"), "新: TUI の argv の時と同じく sub の固定の settings を付ける");
          continue;
        }
        const old = legacy.buildTempLaunch({ ...common, main: { ...main, args } });
        assert.deepEqual({ command: typed.command, env: typed.env, cwd: typed.cwd }, { command: old.command, env: old.env, cwd: old.cwd }, `${mode}: launch parity`);
        sameArgs(tempArgsOf(typed.options), old.args, `${mode}: ${label}`);
        const copy = structuredClone(typed.options);
        const copies = new Map([["/plugins/ready", "/copies/ready"]]);
        let oldArgs = legacy.withKeyHeader(old.args, key);
        oldArgs = legacy.withPluginCopies(oldArgs, copies);
        const servers = copy.mcpConfig?.mcpServers as Record<string, { headers?: Record<string, string> }> | undefined;
        if (servers?.bantou) servers.bantou.headers = { ...(servers.bantou.headers ?? {}), "X-Bantou-Session": key };
        if (copy.pluginDirs?.length) {
          const dirs = copy.pluginDirs.flatMap(d => copies.has(d) ? [copies.get(d)!] : []);
          if (dirs.length) copy.pluginDirs = dirs;
          else delete copy.pluginDirs;
        }
        if (options.pluginDirs?.length) {
          const note = "参照フォルダの skill・command・agent（/plugins/dropped）は、置き場の応答が遅いので今回は読み込んでいない。";
          oldArgs = legacy.withNote(oldArgs, note);
          copy.appendSystemPrompt += `\n${note}`;
        }
        if (wrapped) {
          const pinned = { TMPDIR: "/temp/fixed", TMP: "/temp/fixed", TEMP: "/temp/fixed" };
          oldArgs = legacy.pinSettingsEnv(oldArgs, pinned);
          if (copy.settings) {
            const cur = copy.settings.env;
            copy.settings = { ...copy.settings, env: { ...(typeof cur === "object" && cur !== null && !Array.isArray(cur) ? cur : {}), ...pinned } };
          }
          oldArgs = legacy.withNote(oldArgs, SANDBOX_NOTE);
          copy.appendSystemPrompt += `\n${SANDBOX_NOTE}`;
        }
        sameArgs(tempArgsOf(copy), oldArgs, `${mode}: downstream ${label}`);
        assert.deepEqual(tempExtraArgsOf(copy), legacy.extraArgsOf(oldArgs), `${mode}: downstream extra args`);
        assert.deepEqual(checkTempOptions(copy), legacy.checkTempArgs(oldArgs), `${mode}: downstream ${label}: 受理の検査の結果`);
      }
      assert.deepEqual(options, snapshot, "main options must not mutate");
      const visible = JSON.stringify({ options: typed.options, args: tempArgsOf(typed.options), notes: typed.notes });
      for (const value of ["sub-token-marker", "main-token-marker", "private-marker", "user-secret-marker", "other-secret-marker", "auth-marker", "danger-marker"]) assert.ok(!visible.includes(value), "secret value leaked outside env");
      assert.equal(typed.env.BANTOU_SESSION_TOKEN, "sub-token-marker");
      assert.equal(typed.env.ANTHROPIC_API_KEY, "auth-marker");
    });
  }
}
