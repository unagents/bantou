import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeTempTool } from "../src/temp/tool-policy.js";

test("tool-policy: 道具ごとの判定", () => {
  assert.equal(judgeTempTool("Bash", { command: "ls" }).decision, "allow");
  assert.equal(judgeTempTool("Bash", { command: "rm -rf /" }).decision, "deny");
  assert.equal(judgeTempTool("Bash", {}).decision !== "allow", true);
  for (const t of ["Edit", "Write", "NotebookEdit", "MultiEdit"]) assert.equal(judgeTempTool(t, {}).decision, "deny");
  for (const t of ["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "Task"]) assert.equal(judgeTempTool(t, {}).decision, "allow");
  assert.equal(judgeTempTool("mcp__bantou__send_to_main", {}).decision, "allow");
  assert.equal(judgeTempTool("mcp__bantou__remote_start", {}).decision, "deny");
  assert.equal(judgeTempTool("mcp__other__x", {}).decision, "ask");
  assert.equal(judgeTempTool("Unknown", {}).decision, "ask");
});
