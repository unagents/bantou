import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEX_CAPABILITIES } from "../src/agents/codex/adapter.js";
import { CLAUDE_CAPABILITIES } from "../src/agents/registry.js";
import { modelFor } from "../src/remote-control.js";

test("center 共通の model は claude にだけ効く。codex は agentConfig.model がある時だけ渡す", () => {
  assert.equal(modelFor(CLAUDE_CAPABILITIES, undefined, "claude-x"), "claude-x");
  assert.equal(modelFor(CLAUDE_CAPABILITIES, { model: "claude-y" }, "claude-x"), "claude-y", "session ごとの model（W32）は center 共通の model より先");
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

test("使用量: 起動し直した codex の session は、新しい会話の値が届くまで null（claude は従来どおり sweep まで前の値）", async () => {
  const { createContextUsageTracker } = await import("../src/context-usage.js");
  const { createAgentEventHub } = await import("../src/agents/events-hub.js");
  let startedAt = "t1";
  const targets = (freshStart: boolean) => () => [{ name: "s", path: "/p", startedAt, running: true, freshStart }];
  for (const [fresh, expectAfter] of [[true, null], [false, "old"]] as const) {
    startedAt = "t1";
    const hub = createAgentEventHub();
    const tr = createContextUsageTracker({ targets: targets(fresh), onChange: () => {} });
    tr.attach(hub);
    hub.publish("s", [{ type: "usage", at: 1, usedTokens: 10, windowTokens: 100, percent: 10 } as never]);
    assert.equal(tr.get("s")?.usedTokens, 10);
    startedAt = "t2";
    assert.equal(tr.get("s", { startedAt, freshStart: fresh })?.usedTokens === 10 ? "old" : null, expectAfter);
    hub.publish("s", [{ type: "usage", at: 2, usedTokens: 20, windowTokens: 100, percent: 20 } as never]);
    assert.equal(tr.get("s")?.usedTokens, 20);
  }
});
