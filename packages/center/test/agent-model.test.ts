import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEX_CAPABILITIES } from "../src/agents/codex/adapter.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/registry.js";
import { modelFor } from "../src/remote-control.js";

test("center 共通の model は claude にだけ効く。codex は agentConfig.model がある時だけ渡す", () => {
  assert.equal(modelFor(CLAUDE_CAPABILITIES, undefined, "claude-x"), "claude-x");
  assert.equal(modelFor(CLAUDE_CAPABILITIES, { model: "ignored" }, undefined), undefined);
  assert.equal(modelFor(CODEX_CAPABILITIES, undefined, "claude-x"), undefined, "claude の model の名前は codex に渡らない");
  assert.equal(modelFor(CODEX_CAPABILITIES, { model: "gpt-x" }, "claude-x"), "gpt-x");
  assert.equal(modelFor(CODEX_CAPABILITIES, { model: "" }, "claude-x"), undefined);
});

test("turn の error の理由は lastError に種類の名前だけで出る", async () => {
  const { turnErrorText } = await import("../src/remote-control.js");
  assert.equal(turnErrorText("usage-limit", "usage_limit_exceeded"), "turn が error で終わった: usage-limit（usage_limit_exceeded）");
  assert.doesNotMatch(turnErrorText("other", "bad request: https://x/ k"), /[ \/]x|https:\/\//);
  assert.equal(turnErrorText("other", undefined), "turn が error で終わった: other");
});

test("身代わりの peer の説明は、起きている session にも通じる（「スリープ中」と書かない）", async () => {
  const { standInSummary } = await import("../src/stand-in.js");
  assert.doesNotMatch(standInSummary("h"), /スリープ/);
});
