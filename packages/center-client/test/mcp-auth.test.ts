// The relay of the auth pages: what the web backend tells the center about a request (#286, docs/adr/0002).
import assert from "node:assert/strict";
import { test } from "node:test";
import { authNavigation, createMcpAuthRelay } from "../src/mcp-auth.ts";

const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "same-origin" };

const REFUSED = [
  { "sec-fetch-mode": "cors" }, { "sec-fetch-mode": "no-cors" }, { "sec-fetch-dest": "iframe" }, { "sec-fetch-dest": "empty" }, { "sec-fetch-dest": "image" }, { "sec-fetch-mode": "navigate, navigate" }, { "sec-fetch-mode": "Navigate" },
  { "sec-purpose": "prefetch" }, { "sec-purpose": "prefetch;prerender" }, { "sec-purpose": "" }, { purpose: "prefetch" }, { "x-purpose": "preview" }, { "x-moz": "prefetch" },
];

test("Fetch Metadata: a navigation of the screen, any other navigation, and what is said not to be one", () => {
  assert.equal(authNavigation(NAV), "screen");
  assert.equal(authNavigation({ ...NAV, "sec-fetch-user": "?1" }), "screen");
  // typed, a link of another site, and a browser that does not say (all or a part)
  for (const h of [{}, ...["none", "same-site", "cross-site", "same-origin, same-origin", undefined].map((s) => ({ ...NAV, "sec-fetch-site": s })), { ...NAV, "sec-fetch-mode": undefined }, { ...NAV, "sec-fetch-dest": undefined }]) assert.equal(authNavigation(h), "other", JSON.stringify(h));
  for (const over of REFUSED) {
    assert.equal(authNavigation({ ...NAV, ...over }), "refused", JSON.stringify(over));
    assert.equal(authNavigation(over), "refused", JSON.stringify(over)); // also when it says only that
  }
});

test("the form: the center is told of the screen's navigation and the user together; a refused request reaches nothing", async () => {
  const sent: Record<string, string>[] = [];
  let targets = 0;
  const relay = createMcpAuthRelay({
    getTarget: async () => (targets++, { url: "http://127.0.0.1:1/mcp", token: "t" }) as never,
    fetch: (async (_u: unknown, init: RequestInit) => (sent.push(init.headers as Record<string, string>), new Response("x", { headers: { "content-security-policy": "sandbox allow-forms allow-scripts" } }))) as never,
  });
  const subject = "a".repeat(64);
  const form = "/api/mcp-auth/common/sb/credential/form/abc";
  for (const over of REFUSED) {
    const r = await relay.get("GET", form, { headers: { ...NAV, ...over }, subject });
    assert.deepEqual([r.status, r.headers["cache-control"]], [403, "no-store"]);
  }
  assert.deepEqual([sent.length, targets], [0, 0]);
  assert.equal((await relay.get("GET", form, { headers: { ...NAV, cookie: "c=1", "x-bantou-web-subject": "b".repeat(64) }, subject })).status, 200);
  await relay.get("GET", form);
  await relay.get("GET", form, { headers: {}, subject });
  await relay.get("GET", form, { headers: { ...NAV, "sec-fetch-site": "cross-site", "x-bantou-web-navigation": "document" }, subject });
  await relay.get("GET", form, { headers: NAV, subject: "alice@example.test" });
  // the callback is as before, whatever the browser says
  await relay.get("GET", "/api/mcp-auth/common/sb/credential/callback?code=1", { headers: { ...NAV, "sec-fetch-dest": "iframe" }, subject });
  const bare = { authorization: "Bearer t" };
  assert.deepEqual(sent, [{ ...bare, "x-bantou-web-subject": subject, "x-bantou-web-navigation": "document" }, bare, bare, bare, bare, bare]);
});
