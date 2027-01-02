// The relay of the auth pages: what the web backend tells the center about a request (#286, docs/adr/0002).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpAuthRelay, isPlainNavigation } from "../src/mcp-auth.ts";

const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "same-origin" };

test("a plain navigation: the exact values, and no mark of a prefetch or a prerender", () => {
  assert.equal(isPlainNavigation(NAV), true);
  assert.equal(isPlainNavigation({ ...NAV, "sec-fetch-user": "?1" }), true);
  for (const k of Object.keys(NAV)) assert.equal(isPlainNavigation({ ...NAV, [k]: undefined }), false, k);
  for (const over of [
    { "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "iframe" }, { "sec-fetch-dest": "empty" }, { "sec-fetch-site": "none" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "cross-site" },
    { "sec-fetch-mode": "navigate, navigate" }, { "sec-fetch-mode": "Navigate" }, { "sec-purpose": "prefetch" }, { "sec-purpose": "prefetch;prerender" }, { "sec-purpose": "" }, { purpose: "prefetch" }, { "x-purpose": "preview" }, { "x-moz": "prefetch" },
  ]) assert.equal(isPlainNavigation({ ...NAV, ...over }), false, JSON.stringify(over));
});

test("the center is told of the navigation and the user together, for the form alone", async () => {
  const sent: Record<string, string>[] = [];
  const relay = createMcpAuthRelay({
    getTarget: async () => ({ url: "http://127.0.0.1:1/mcp", token: "t" }) as never,
    fetch: (async (_u: unknown, init: RequestInit) => (sent.push(init.headers as Record<string, string>), new Response("x", { headers: { "content-security-policy": "sandbox allow-forms allow-scripts" } }))) as never,
  });
  const user = "a".repeat(64);
  const form = "/api/mcp-auth/common/sb/credential/form/abc";
  assert.equal((await relay.get("GET", form, user)).status, 200);
  await relay.get("GET", form);
  await relay.get("GET", form, "alice@example.test");
  await relay.get("GET", "/api/mcp-auth/common/sb/credential/callback?code=1", user);
  const bare = { authorization: "Bearer t" };
  assert.deepEqual(sent, [{ ...bare, "x-bantou-web-subject": user, "x-bantou-web-navigation": "document" }, bare, bare, bare]);
});
