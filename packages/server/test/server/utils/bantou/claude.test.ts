import { test } from "node:test";
import assert from "node:assert/strict";
import * as server from "../../../../server/utils/bantou/claude";
import * as plugin from "@agent-hand/bantou-agent-bridge/plugins/claude";

// runClaude の本体と test は agent-bridge/plugins（test/claude/run.test.ts）。server は同じ物を再 export しているだけ。
test("server claude.ts: runClaude・純関数は plugin と同一の実体", () => {
  assert.equal(server.runClaude, plugin.runClaude);
  assert.equal(server.buildClaudeArgs, plugin.buildClaudeArgs);
  assert.equal(server.CLOSE_GRACE_MS, plugin.CLOSE_GRACE_MS);
});

test("server claude.ts: killGroup は pid 無しの子を 1 本へ kill する", () => {
  let sent: string | undefined;
  server.killGroup({ pid: undefined, kill: ((s: string) => { sent = s; return true; }) as never }, "SIGKILL");
  assert.equal(sent, "SIGKILL");
});
