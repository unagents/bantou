// F3-0111: 画面に出る文の言葉・namedAgentChanged の重なり。偽の store だけを使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentAuthState } from "../src/agent-auth.js";
import { AGENT_GONE, NO_AGENT_REASON, pickAgentRow } from "../src/named-agents.js";
import { subscriptionResolvers } from "../src/graphql/resolvers/subscription.js";

test("namedAgentChanged: 同じ中身は続けて流さず、中身が変われば流す", async () => {
  const auth = createAgentAuthState();
  const row = { id: "a-1", name: "n", kind: "claude", isDefault: false, createdAt: "" };
  let cur: typeof row | null = row;
  const services = { agentAuth: auth, namedAgents: { get: async () => cur }, namedAgentSessions: () => [] };
  const it = (await subscriptionResolvers.namedAgentChanged!.subscribe(null, {}, { services } as never))[Symbol.asyncIterator]();
  auth.notify("a-1"); auth.notify("a-1"); auth.notify("a-1");
  const first = (await it.next()).value as { removed: boolean };
  assert.equal(first.removed, false);
  await new Promise((r) => setTimeout(r, 50));
  cur = { ...row, name: "n2" };
  auth.notify("a-1");
  const second = (await it.next()).value as { agent: { name: string } };
  assert.equal(second.agent.name, "n2");
  cur = null;
  auth.notify("a-1");
  assert.equal(((await it.next()).value as { removed: boolean }).removed, true);
  await it.return?.();
});

test("断りの文に内側の言葉・id が出ない", () => {
  assert.equal(AGENT_GONE, "そのエージェントは無い（外された）");
  assert.match(NO_AGENT_REASON, /center の設定 → エージェント で追加する/);
  const r = pickAgentRow([], { agentId: "a-zzzz" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.doesNotMatch(r.reason, /a-zzzz|全体設定|置き場/);
});
