import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { removeTempClaudeFiles } from "../src/temp/temp-files.js";
import { dropMainStateHooks, tempSettings } from "../src/temp/temp-launch.js";
import { hookCommand, statusLineCommand, statusLineSettings } from "../src/agents/claude/settings.js";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";

test("D14: 閉じる時の片付け: 自分の id の dir だけ消し、ほかの id・project の会話の file・symlink の先は残る", () => {
  const root = mkdtempSync(join(process.cwd(), "tmp-d14-"));
  try {
    const cfg = join(root, "cfg");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "x");
    const f = (...p: string[]) => join(cfg, ...p);
    mkdirSync(f("projects", "projA", ID, "subagents"), { recursive: true });
    writeFileSync(f("projects", "projA", ID, "subagents", "meta.json"), "{}");
    mkdirSync(f("projects", "projA", OTHER), { recursive: true });
    writeFileSync(f("projects", "projA", `${ID}.jsonl`), "conv"); // 会話の file は触らない
    writeFileSync(f("projects", "projA", `${OTHER}.jsonl`), "conv");
    mkdirSync(f("projects", "projB"), { recursive: true });
    symlinkSync(outside, f("projects", "projB", ID)); // symlink は辿らない
    symlinkSync(outside, f("projects", "linkproj")); // project が symlink でも辿らない
    mkdirSync(f("session-env", ID), { recursive: true });
    mkdirSync(f("session-env", OTHER), { recursive: true });
    mkdirSync(f("file-history", ID), { recursive: true });
    mkdirSync(f("file-history", OTHER), { recursive: true });

    assert.equal(removeTempClaudeFiles(ID, { configDir: cfg }), 3);
    assert.equal(existsSync(f("projects", "projA", ID)), false);
    assert.equal(existsSync(f("session-env", ID)), false);
    assert.equal(existsSync(f("file-history", ID)), false);
    assert.equal(existsSync(f("projects", "projA")), true, "project の dir は残る");
    assert.equal(existsSync(f("projects", "projA", `${ID}.jsonl`)), true);
    assert.equal(existsSync(f("projects", "projA", `${OTHER}.jsonl`)), true);
    assert.equal(existsSync(f("projects", "projA", OTHER)), true);
    assert.equal(existsSync(f("session-env", OTHER)), true);
    assert.equal(existsSync(f("file-history", OTHER)), true);
    assert.equal(existsSync(join(outside, "keep.txt")), true, "symlink の先は消さない");
    assert.equal(existsSync(f("projects", "projB", ID)), true, "symlink 自体も触らない");
    // UUID でない id・無い dir は何もしない
    assert.equal(removeTempClaudeFiles("..", { configDir: cfg }), 0);
    assert.equal(removeTempClaudeFiles("", { configDir: cfg }), 0);
    assert.equal(removeTempClaudeFiles(ID, { configDir: join(root, "none") }), 0);
    // CLAUDE_CONFIG_DIR を見る
    mkdirSync(f("session-env", ID), { recursive: true });
    assert.equal(removeTempClaudeFiles(ID, { env: { CLAUDE_CONFIG_DIR: cfg } }), 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("D14: 一時チャットの起動の設定から center の状態の hook を外す（利用者の hook・関門は残る）", () => {
  const url = "http://127.0.0.1:1234/sessions/proj/hook";
  const self = ["/opt/bin/bantou-center"];
  const main = JSON.stringify({
    ...statusLineSettings(statusLineCommand("http://127.0.0.1:1234/sessions/proj/status-line", self), hookCommand(url, self)),
    permissions: { allow: ["Bash(*)"] },
  });
  const withUser = JSON.parse(main) as { hooks: Record<string, unknown[]> };
  withUser.hooks.PreToolUse.push({ matcher: "Bash", hooks: [{ type: "command", command: "/home/u/my-hook.sh" }] });
  withUser.hooks.Stop.push({ hooks: [{ type: "command", command: "/home/u/stop.sh" }, { type: "command", command: hookCommand(url, self) }] });
  const gate = { url: "http://127.0.0.1:1234/temp-gate", command: ["/opt/bin/bantou-center", "temp-gate-hook"] };
  const out = JSON.parse(tempSettings(JSON.stringify(withUser), gate, "proj") as string) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> };
  const all = Object.values(out.hooks).flat().flatMap((e) => e.hooks.map((h) => h.command));
  assert.equal(all.some((c) => /'hook' '--url'/.test(c)), false, "状態の hook が残っていない");
  assert.ok(all.includes("/home/u/my-hook.sh") && all.includes("/home/u/stop.sh"), "利用者の hook は残る");
  assert.ok(out.hooks.PreToolUse[0]!.hooks[0]!.command.includes("temp-gate-hook"), "関門が先頭");
  assert.equal(Object.keys(out.hooks).includes("SessionStart"), false, "空になった event は消える");
  // 関門なし・hook が全部状態用なら hooks ごと消える
  const only = JSON.parse(tempSettings(main) as string) as { hooks?: unknown };
  assert.equal(only.hooks, undefined);
  // 形が違う物は触らない
  assert.deepEqual(dropMainStateHooks({ X: "str", Y: [{ matcher: "*" }] }), { X: "str", Y: [{ matcher: "*" }] });
});
