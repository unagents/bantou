import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphqlError } from "../api/graphql-client";
import { conversationSupport, Q_CENTER_FEATURES, supportsConversation } from "../api/center-features";

test("UI8: protocolFeatures に conversation-v1 が在る center は新しい", async () => {
  assert.equal(supportsConversation({ centerVersion: { protocolFeatures: ["conversation-v1"] } }), true);
  let asked = "";
  assert.equal(await conversationSupport(async (d) => ((asked = d), { centerVersion: { version: "1", protocolFeatures: ["x", "conversation-v1"] } })), true);
  assert.equal(asked, Q_CENTER_FEATURES);
});

test("UI8: protocolFeatures が空・無い center は古い", async () => {
  assert.equal(supportsConversation({ centerVersion: { protocolFeatures: [] } }), false);
  assert.equal(supportsConversation({ centerVersion: {} }), false);
  assert.equal(supportsConversation(null), false);
  assert.equal(await conversationSupport(async () => ({ centerVersion: { protocolFeatures: [] } })), false);
});

test("UI8: field を知らない古い center の断り（Cannot query field）は古いと見なす", async () => {
  const reject = async () => {
    throw new GraphqlError('Cannot query field "protocolFeatures" on type "CenterVersion".', "GRAPHQL_VALIDATION_FAILED");
  };
  assert.equal(await conversationSupport(reject), false);
  const rejectQuery = async () => {
    throw new Error('Cannot query field "centerVersion" on type "Query".');
  };
  assert.equal(await conversationSupport(rejectQuery), false);
});

test("UI8: つながらない等の他の失敗は分からない（案内を出さない）", async () => {
  assert.equal(await conversationSupport(async () => { throw new Error("fetch failed"); }), null);
});
