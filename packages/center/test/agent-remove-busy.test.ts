import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";

test("F1-0111 7: ログインの途中の行は、外す・名前や path の変更を理由つきで断る（store には触れない）", async () => {
  let touched = 0;
  const services = {
    namedAgents: { remove: async () => { touched++; return true; }, update: async () => { touched++; return {}; } },
    agentLogin: { hasActiveAttempt: (id: string) => id === "a-1" },
  };
  const ctx = { services } as never;
  await assert.rejects(Promise.resolve(mutationResolvers.deleteNamedAgent!(null, { id: "a-1" }, ctx)), /ログインの途中/);
  await assert.rejects(Promise.resolve(mutationResolvers.updateNamedAgent!(null, { id: "a-1", name: "x" }, ctx)), /ログインの途中/);
  assert.equal(touched, 0);
  assert.equal(await mutationResolvers.deleteNamedAgent!(null, { id: "a-2" }, ctx), true);
  assert.equal(touched, 1);
});
