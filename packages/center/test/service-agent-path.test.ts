import assert from "node:assert/strict";
import { test } from "node:test";
import { disableLoginShellDiscovery, findViaLoginShell, resolveClaude, type ClaudeResolveDeps } from "../src/agents/claude/path.js";
import { resolveCodex, type CodexResolveDeps } from "../src/agents/codex/path.js";

const log = (_message: string): void => {};
function deps(exists: string[]): CodexResolveDeps {
  return {
    allowLoginShell: false,
    env: { PATH: "/service/bin:/usr/bin", SHELL: "/must/not/run" },
    home: "/service/home",
    exec: async () => { throw new Error("login shell must never execute"); },
    isExecutable: async (path) => exists.includes(path),
    version: async () => "codex-cli 0.174.0",
  };
}

test("codex サービス探索は明示 PATH の実行ファイルと版を確認する", async () => {
  const r = await resolveCodex(undefined, log, deps(["/service/bin/codex"]));
  assert.deepEqual(r, { ok: true, path: "/service/bin/codex", source: "PATH", version: "0.174.0" });
});

test("codex が明示 PATH に無ければ shell を呼ばず使用不可を返す", async () => {
  let shellCalls = 0;
  const d = deps([]);
  d.exec = async () => { shellCalls++; return "/hidden/codex"; };
  const r = await resolveCodex(undefined, log, d);
  assert.equal(r.ok, false);
  assert.equal(shellCalls, 0);
});

test("process のサービス方針は後から渡された探索依存でも shell を許可しない", async () => {
  disableLoginShellDiscovery();
  let shellCalls = 0;
  const d: ClaudeResolveDeps = { ...deps([]), allowLoginShell: true, exec: async () => { shellCalls++; return "/hidden/claude"; } };
  assert.equal(await findViaLoginShell("claude", d, log), null);
  assert.deepEqual(await resolveClaude(undefined, log, d), { path: "claude", source: "PATH" });
  assert.equal((await resolveCodex(undefined, log, { ...deps([]), ...d })).ok, false);
  assert.equal(shellCalls, 0);
});
