// The Sandbox of the MCP Apps host: the policy built from `_meta.ui.csp`, the HTML handed to the proxy, the proxy's URL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { buildMcpAppCsp, mcpAppCspSources, mcpAppHtmlWithCsp, mcpAppSandboxSrc, MCP_APP_SANDBOX_OPAQUE } from "../api/mcp-app-sandbox-util";

const DEFAULT =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; " +
  "connect-src 'none'; frame-src 'none'; base-uri 'self'; object-src 'none'";

describe("MCP Apps host: the View's policy", () => {
  test("without csp it is the specification's restrictive default", () => {
    for (const v of [undefined, null, {}, "x", 3, { connectDomains: "https://a.example" }]) assert.equal(buildMcpAppCsp(v), DEFAULT);
  });

  test("the declared domains go to their directives only", () => {
    const p = buildMcpAppCsp({
      connectDomains: ["https://api.example", "wss://live.example:8443"],
      resourceDomains: ["https://cdn.example", "https://*.img.example/assets/"],
      frameDomains: ["https://player.example"],
      baseUriDomains: ["https://base.example"],
    });
    const d = Object.fromEntries(p.split("; ").map((x) => [x.slice(0, x.indexOf(" ")), x.slice(x.indexOf(" ") + 1)]));
    assert.equal(d["default-src"], "'none'");
    assert.equal(d["script-src"], "'self' 'unsafe-inline' https://cdn.example https://*.img.example/assets/");
    assert.equal(d["style-src"], "'self' 'unsafe-inline' https://cdn.example https://*.img.example/assets/");
    assert.equal(d["img-src"], "'self' data: https://cdn.example https://*.img.example/assets/");
    assert.equal(d["font-src"], "https://cdn.example https://*.img.example/assets/");
    assert.equal(d["media-src"], "'self' data: https://cdn.example https://*.img.example/assets/");
    assert.equal(d["connect-src"], "https://api.example wss://live.example:8443");
    assert.equal(d["frame-src"], "https://player.example");
    assert.equal(d["base-uri"], "https://base.example");
    assert.equal(d["object-src"], "'none'");
  });

  test("a declared value cannot add a keyword or a directive", () => {
    const bad = ["'unsafe-eval'", "*", "https:", "data:", "https://a.example; script-src *", "https://a.example 'unsafe-eval'", "https://a.example,https://b.example",
      "javascript://x", "https://a.example/'x", "https://a.example\nx", "", 7, null, "https://" + "a".repeat(3000) + ".example"];
    assert.deepEqual(mcpAppCspSources(bad), []);
    assert.equal(buildMcpAppCsp({ connectDomains: bad, resourceDomains: bad, frameDomains: bad, baseUriDomains: bad }), DEFAULT);
    assert.deepEqual(mcpAppCspSources(["https://a.example", "https://a.example", "http://localhost:3000", "https://a.example:*"]), ["https://a.example", "http://localhost:3000", "https://a.example:*"]);
  });

  test("the policy comes before everything of the resource", () => {
    const html = "<!-- <head> --><script>x()</script><!DOCTYPE html><html><head><title>t</title></head><body></body></html>";
    const out = mcpAppHtmlWithCsp(html, DEFAULT);
    assert.ok(out.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '));
    assert.ok(out.endsWith(`">${html}`));
    assert.equal(mcpAppHtmlWithCsp("", 'a "b" & c'), '<!doctype html><meta http-equiv="Content-Security-Policy" content="a &quot;b&quot; &amp; c">');
  });
});

describe("MCP Apps host: the proxy's URL", () => {
  const policy = buildMcpAppCsp({ connectDomains: ["https://api.example"] });
  const cspOf = (src: string | null) => {
    assert.ok(src);
    const m = src.match(/[?&]csp=([^&#]*)/);
    assert.ok(m, src);
    return decodeURIComponent(m[1] as string);
  };

  test("another origin: the URL carries the policy", () => {
    const a = mcpAppSandboxSrc("mcpappsandbox://localhost/", "tauri://localhost/index.html", policy);
    assert.ok(a?.startsWith("mcpappsandbox://localhost/?csp="), String(a));
    assert.equal(cspOf(a), policy);
    const b = mcpAppSandboxSrc("http://mcpappsandbox.localhost/", "http://tauri.localhost/", policy);
    assert.ok(b?.startsWith("http://mcpappsandbox.localhost/?csp="), String(b));
    assert.equal(cspOf(b), policy);
    const c = mcpAppSandboxSrc("https://sandbox.example:8443/proxy.html?v=1#x", "https://bantou.example/", policy);
    assert.ok(c?.startsWith("https://sandbox.example:8443/proxy.html?v=1&csp="), String(c));
    assert.ok(!c?.includes("#"));
    assert.equal(cspOf(c), policy);
    assert.ok(mcpAppSandboxSrc("https://bantou.example:8443/", "https://bantou.example/", policy), "another port is another origin");
  });

  test("#290: the Host's own address only for a page that runs in an opaque origin", () => {
    const own = "https://bantou.example/api/mcp-app-sandbox";
    assert.ok(mcpAppSandboxSrc(own, "https://bantou.example/", policy, true)?.startsWith(`${own}?csp=`));
    assert.equal(mcpAppSandboxSrc(own, "https://bantou.example/", policy), null);
    for (const u of ["about:blank", "data:text/html,x", "blob:https://bantou.example/1", "javascript:alert(1)"]) assert.equal(mcpAppSandboxSrc(u, "https://bantou.example/", policy, true), null, u);
    assert.ok(!MCP_APP_SANDBOX_OPAQUE.includes("allow-same-origin"));
  });
  test("no sandbox, the Host's own origin, or not a place to load: null", () => {
    for (const s of [undefined, null, "", "not a url", "https://bantou.example/sandbox.html", "HTTPS://BANTOU.example/x", "javascript:alert(1)", "data:text/html,x", "about:blank", "blob:https://x.example/1", "file:///tmp/x.html"])
      assert.equal(mcpAppSandboxSrc(s, "https://bantou.example/app", policy), null, String(s));
    assert.equal(mcpAppSandboxSrc("https://sandbox.example/", "not a url", policy), null);
  });
});

describe("MCP Apps host: the proxy page", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "mcp-app", "sandbox-proxy.html"), "utf8");

  test("it loads nothing from elsewhere and only relays", () => {
    assert.ok(!/<script[^>]+src=|<link\b|@import|fetch\(|XMLHttpRequest|WebSocket|eval\(|new Function/.test(html));
    assert.ok(html.includes('"ui/notifications/sandbox-"'));
    assert.ok(html.includes('PREFIX + "proxy-ready"'));
    assert.ok(html.includes('PREFIX + "resource-ready"'));
    assert.ok(html.includes("allow-scripts allow-same-origin"));
  });
});
