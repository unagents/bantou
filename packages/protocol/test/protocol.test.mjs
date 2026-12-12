import { test } from "node:test";
import assert from "node:assert/strict";
import {
  workspaceKey, sessionsPath,
  formatReply,
} from "../dist/index.js";

test("workspaceKey replaces / with -", () => {
  assert.equal(workspaceKey("/Users/koube/work/x"), "-Users-koube-work-x");
  assert.equal(
    sessionsPath("/home/u", "/a/b"),
    "/home/u/.local/share/bantou/-a-b/sessions.json",
  );
});

test("reply text", () => {
  assert.equal(formatReply("A", "B"), "【ユーザー回答（原文）】\nA\n\n【bantou 指示】\nB");
});
