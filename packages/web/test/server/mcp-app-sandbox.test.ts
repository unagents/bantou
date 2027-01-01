import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMcpAppCsp } from "../../../ui/api/mcp-app-sandbox-util";
import { mcpAppSandboxPolicy } from "../../server/utils/mcp-app-sandbox";

const HOST = "web.example";
const TAIL = "; frame-ancestors 'self'; sandbox allow-scripts";
const DEFAULT = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'${TAIL}`;

test("既定の policy は Host の既定から 'self' を除いた物で、opaque origin にする", () => {
  assert.equal(mcpAppSandboxPolicy(buildMcpAppCsp(undefined), HOST), DEFAULT);
  assert.equal(mcpAppSandboxPolicy(undefined, HOST), DEFAULT);
});

test("宣言された domain は残る", () => {
  const p = mcpAppSandboxPolicy(buildMcpAppCsp({ resourceDomains: ["https://cdn.example"], connectDomains: ["https://api.example"] }), HOST);
  assert.ok(p.includes("script-src 'unsafe-inline' https://cdn.example;"));
  assert.ok(p.includes("connect-src https://api.example;"));
  assert.ok(!p.includes("'self' ") && p.endsWith(TAIL));
});

test("Host の形でない policy は既定に替える（sandbox の上書きを含む）", () => {
  for (const bad of [
    "script-src *",
    "default-src 'none'; script-src 'unsafe-eval'",
    "default-src 'none'; script-src *",
    "default-src 'none'; sandbox allow-scripts allow-same-origin",
    "default-src 'none'; frame-ancestors *",
    "default-src 'none', default-src *",
    "default-src 'none'\r\nX-Other: 1",
    `default-src 'none'; img-src https://${"a".repeat(17000)}`,
    ["default-src 'none'", "default-src 'none'"],
  ])
    assert.equal(mcpAppSandboxPolicy(bad, HOST), DEFAULT, String(bad).slice(0, 60));
});

test("App が宣言した Web 自身の host は、どの directive からも除く", () => {
  const own = ["https://web.example", "http://WEB.example:8443", "https://web.example/api/", "wss://web.example", "https://*.example"];
  const p = mcpAppSandboxPolicy(buildMcpAppCsp({ resourceDomains: own, connectDomains: own, frameDomains: own, baseUriDomains: own }), "web.example:443");
  assert.ok(!/web\.example|\*\.example/i.test(p), p);
  assert.ok(p.includes("connect-src 'none'") && p.includes("frame-src 'none'") && p.includes("base-uri 'none'"), p);
  const other = ["https://cdn.web.example", "https://notweb.example", "https://*.web.example"];
  const q = mcpAppSandboxPolicy(buildMcpAppCsp({ connectDomains: other }), "web.example");
  assert.ok(q.includes(`connect-src ${other.join(" ")};`), q);
});

test("Host を読めない要求では、宣言を使わない", () => {
  const csp = buildMcpAppCsp({ connectDomains: ["https://api.example"] });
  for (const host of [undefined, "", "a b", "[::1]:80"]) assert.equal(mcpAppSandboxPolicy(csp, host), DEFAULT, String(host));
});
