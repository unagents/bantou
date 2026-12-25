import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTempLaunchOf, tempArgsOf, checkTempOptions, tempSettingsOf } from "../src/temp/temp-launch.js";
import { checkTempArgs as legacyCheckTempArgs } from "./helpers/legacy-temp-oracle.js";
import { judgeSlash, knowsSkillShellSetting } from "../src/temp/slash.js";
import { judgeTool } from "../src/temp/tool-gate.js";

const gate = { url: "http://127.0.0.1:1/temp-gate", command: ["/bin/true", "gate-hook"] };
const main = (settings: Record<string, unknown> | null = null) => ({ command: "claude", options: { kind: "claude" as const, permissionMode: "default" as const, mcpConfig: null, settings }, env: {}, cwd: "/work" });
const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf("--settings") + 1]) as Record<string, unknown>;

test("D18-1: tempSettingsOf は disableSkillShellExecution を true に固定（利用者の false を上書き）", () => {
  for (const v of [{}, { disableSkillShellExecution: false }, { disableSkillShellExecution: "no" }]) {
    assert.equal(tempSettingsOf(v, gate, "s").disableSkillShellExecution, true, JSON.stringify(v));
  }
});

test("D18-1: 起動の引数に設定が入り、無い物は checkTempOptions が断る", () => {
  const l = buildTempLaunchOf({ session: "s", main: main({ disableSkillShellExecution: false }), subToken: "t", gate, claudeVersion: "2.1.347" });
  const args = tempArgsOf(l.options);
  assert.equal(settingsOf(args).disableSkillShellExecution, true);
  assert.deepEqual(checkTempOptions(l.options), []);
  assert.deepEqual(legacyCheckTempArgs(args), [], "旧い argv の検査でも通る");
  const st: Record<string, unknown> = { ...l.options.settings };
  delete st.disableSkillShellExecution;
  assert.ok(checkTempOptions({ ...l.options, settings: st }).includes("disableSkillShellExecution"));
  assert.ok(checkTempOptions({ ...l.options, settings: { ...st, disableSkillShellExecution: false } }).includes("disableSkillShellExecution"));
  const { settings: _dropped, ...noSettings } = l.options;
  assert.ok(checkTempOptions(noSettings).length > 0);
});

test("D18-1: 版が知らない・分からない時は Skill を禁止、新しい版では通す", () => {
  const dis = (v: string | null | undefined) => {
    const l = buildTempLaunchOf({ session: "s", main: main(), subToken: "t", gate, ...(v === undefined ? {} : { claudeVersion: v }) });
    return l.options.disallowedTools;
  };
  for (const v of ["2.1.346", "2.1.330", "1.9.0", "", null, "abc"]) assert.ok(dis(v).includes("Skill"), String(v));
  for (const v of ["2.1.347", "2.1.348", "2.2.0", "3.0.0", "2.10.0"]) assert.ok(!dis(v).includes("Skill"), v);
  assert.equal(judgeTool("Skill", { skill: "x" }).decision, "allow");
});

test("D18-1: 版の比較", () => {
  assert.equal(knowsSkillShellSetting("2.1.347"), true);
  assert.equal(knowsSkillShellSetting("2.1.99"), false);
  assert.equal(knowsSkillShellSetting(undefined), false);
});

test("D18-1: / で始まる発言: 古い・不明な版は全部断る", () => {
  for (const v of [null, "2.1.330"]) for (const t of ["/probe", "  /probe x", "\n/clear", "​/probe", "/"]) assert.equal(judgeSlash(t, v).ok, false, `${v} ${JSON.stringify(t)}`);
  assert.equal(judgeSlash("hello /probe", null).ok, true);
  assert.equal(judgeSlash("ふつうの文", "2.1.330").ok, true);
});

test("D18-1: 新しい版: 権限・設定を変え得る物と会話の操作は断り、他は通す", () => {
  for (const n of ["permissions", "hooks", "add-dir", "mcp", "plugin", "config", "model", "login", "agents", "allowed-tools", "clear", "compact", "PERMISSIONS", "plugin:hooks"]) assert.equal(judgeSlash(`/${n} x`, "2.1.347").ok, false, n);
  for (const n of ["probe", "review-notes", "my-skill"]) assert.equal(judgeSlash(`/${n}`, "2.1.347").ok, true, n);
});
