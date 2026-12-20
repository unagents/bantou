import { test } from "node:test";
import assert from "node:assert/strict";
import { toServerLevelTools } from "../../../../server/utils/bantou/worker";
import { workerApproves } from "../../../../../agent-bridge/src/plugins/codex/run";

test("Codex へ渡す許可は server 単位。道具ごと・* は server に畳み、重複しない", () => {
  const out = toServerLevelTools(["mcp__bantou__bash", "mcp__bantou__prepare_workspace", "mcp__fetch", "mcp__openspec__*", "mcp__my_srv__x"]);
  assert.deepEqual(out, ["mcp__bantou", "mcp__fetch", "mcp__openspec", "mcp__my_srv"]);
});

test("server 単位の形は Codex の plugin が approve にする。道具ごとの形は approve にならない", () => {
  const p = (allowedTools: string[]) => ({ mode: "default", allowedTools } as never);
  assert.equal(workerApproves(p(toServerLevelTools(["mcp__bantou__bash"])), "bantou"), true);
  assert.equal(workerApproves(p(["mcp__bantou__bash"]), "bantou"), false);
  assert.equal(workerApproves(p(toServerLevelTools(["mcp__fetch"])), "openspec"), false);
});
