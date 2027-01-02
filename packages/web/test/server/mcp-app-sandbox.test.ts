import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMcpAppCsp } from "../../../ui/api/mcp-app-sandbox-util";
import { checkMcpAppSandbox } from "../../bin/web-config-check.mjs";
import { mcpAppSandboxPolicy } from "../../server/utils/mcp-app-sandbox-policy";

const HOST = "https://web.example";
const TAIL = "; frame-ancestors https://web.example";
const DEFAULT = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'" + TAIL;

test("既定の policy は Host の既定から 'self' を除き、埋め込める親を足した物", () => {
  assert.equal(mcpAppSandboxPolicy(buildMcpAppCsp(undefined), HOST), DEFAULT);
  assert.equal(mcpAppSandboxPolicy(undefined, HOST), DEFAULT);
});

test("宣言された domain は残る", () => {
  const p = mcpAppSandboxPolicy(buildMcpAppCsp({ resourceDomains: ["https://cdn.example"], connectDomains: ["https://api.example"] }), HOST);
  assert.ok(p.includes("script-src 'unsafe-inline' https://cdn.example;"));
  assert.ok(p.includes("connect-src https://api.example;"));
  assert.ok(!p.includes("'self'") && p.endsWith(TAIL));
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
    // builder が作る文を 1 か所だけ変えた物
    ...[
      (p: string) => p.replace("https://api.example", "data:"),
      (p: string) => p.replace("https://api.example", "blob:"),
      (p: string) => p.replace("https://api.example", "https:"),
      (p: string) => p.replace("https://api.example", "ftp://api.example"),
      (p: string) => p.replace("https://api.example", "javascript://api.example"),
      (p: string) => p.replace("https://api.example", "api.example"),
      (p: string) => p.replace("https://api.example", "https://*"),
      (p: string) => p.replace("https://api.example", "'strict-dynamic'"),
      (p: string) => p.replace("https://api.example", "'none' https://api.example"),
      (p: string) => p.replace("https://api.example", "https://api.example https://api.example"),
      (p: string) => p.replace("'unsafe-inline'", "'unsafe-inline' 'unsafe-hashes'"),
      (p: string) => p.replace("'unsafe-inline'", "'unsafe-inline' data:"),
      (p: string) => p.replace("object-src 'none'", "object-src https://cdn.example"),
      (p: string) => p.replace("img-src 'self' data:", "img-src 'self' data: https://other.example"),
      (p: string) => p.replace("connect-src", "CONNECT-SRC"),
      (p: string) => p.replace("connect-src", " connect-src"),
      (p: string) => `${p}; connect-src https://other.example`,
      (p: string) => `${p}; object-src 'none'`,
      (p: string) => `${p};`,
      (p: string) => p.replace("default-src 'none'; ", "default-src 'none'; default-src 'none'; "),
      (p: string) => p.split("; ").reverse().join("; "),
      (p: string) => p.split("; ").slice(0, -1).join("; "),
    ].map((change) => {
      const good = buildMcpAppCsp({ resourceDomains: ["https://cdn.example"], connectDomains: ["https://api.example"] });
      assert.notEqual(mcpAppSandboxPolicy(good, HOST), DEFAULT);
      assert.notEqual(change(good), good);
      return change(good);
    }),
  ])
    assert.equal(mcpAppSandboxPolicy(bad, HOST), DEFAULT, String(bad).slice(0, 400));
});

test("App が宣言した Web 自身の host は、どの directive からも除く", () => {
  const own = ["https://web.example", "http://WEB.example:8443", "https://web.example/api/", "wss://web.example", "https://*.example"];
  const p = mcpAppSandboxPolicy(buildMcpAppCsp({ resourceDomains: own, connectDomains: own, frameDomains: own, baseUriDomains: own }), HOST);
  assert.ok(!/web\.example|\*\.example/i.test(p.replace(TAIL, "")), p);
  assert.ok(p.includes("connect-src 'none'") && p.includes("frame-src 'none'") && p.includes("base-uri 'none'"), p);
  const other = ["https://cdn.web.example", "https://notweb.example", "https://*.web.example"];
  const q = mcpAppSandboxPolicy(buildMcpAppCsp({ connectDomains: other }), HOST);
  assert.ok(q.includes(`connect-src ${other.join(" ")};`), q);
});

test("Web 自身の host は、書き方が違っても除く", () => {
  const only = (source: string, host: string) => mcpAppSandboxPolicy(buildMcpAppCsp({ connectDomains: [source] }), host).includes("connect-src 'none'");
  for (const [source, host] of [
    ["https://web.example", "https://web.example:8444"],
    ["https://web.example:*", "https://web.example"],
    ["https://web.example:8443", "https://web.example"],
    ["http://127.1:8787", "http://127.0.0.1:8787"],
    ["http://2130706433", "http://127.0.0.1"],
    ["http://0x7f.0.0.1", "http://127.0.0.1"],
  ] as const) assert.ok(only(source, host), `${source} ${host}`);
  assert.ok(!only("https://api.example", HOST));
});

test("設定: 別の origin だけを受ける。同じ host は port が違えば良い", () => {
  const check = (o: object, listen = 3000) => {
    const errors: string[] = [];
    const config = checkMcpAppSandbox({ url: "https://web.example:8443/mcp-app-sandbox", parentOrigin: "https://web.example", port: 3001, ...o }, listen, (e) => void errors.push(e));
    return { errors, config };
  };
  assert.deepEqual(check({}), { errors: [], config: { url: "https://web.example:8443/mcp-app-sandbox", parentOrigin: "https://web.example", port: 3001 } });
  assert.deepEqual(check({ url: "https://app.example" }).config?.url, "https://app.example/");
  // 外の Worker が配る時: 明示した時だけ port を省ける
  const page = "https://web.example:8443/mcp-app-sandbox/index.html";
  assert.deepEqual(check({ url: page, port: undefined, external: true }), { errors: [], config: { url: page, parentOrigin: "https://web.example" } });
  for (const bad of [
    { url: "https://web.example/mcp-app-sandbox" },
    { url: "https://web.example:443/mcp-app-sandbox" },
    { url: "http://web.example:8443/" },
    { url: "https://u:p@web.example:8443/" },
    { url: "https://web.example:8443/?a=1" },
    { url: "https://web.example:8443/a/../b" },
    { url: 'https://web.example:8443/"x' },
    { url: "data:text/html,x" },
    { url: undefined },
    { parentOrigin: "https://web.example/app" },
    { parentOrigin: "null" },
    { port: 3000 },
    { port: "3001" },
    { port: 0 },
    { extra: 1 },
    { port: undefined },
    { external: true },
    { port: undefined, external: false },
    { port: undefined, external: "true" },
    { url: "https://web.example/mcp-app-sandbox/index.html", port: undefined, external: true },
    { url: "https://web.example:8443/..html" },
  ]) assert.ok(check(bad).errors.length > 0, JSON.stringify(bad));
});
