import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildMcpAppCsp } from "../../../ui/api/mcp-app-sandbox-util";
import { createMcpAppSandboxHandler, mcpAppSandboxUrlFor, useExternalMcpAppSandbox } from "../../server/utils/mcp-app-sandbox";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";

// #290: 配備する artifact その物（build:sandbox-worker の出力）を読み込んで確かめる。Cloudflare には触れない。
const pkg = fileURLToPath(new URL("../..", import.meta.url));
const PARENT = "https://web.example.com";
const PAGE = "/mcp-app-sandbox/index.html";
const URL_ = `${PARENT}:8443${PAGE}`;
const args = (o: Record<string, string> = {}) => Object.entries({ url: URL_, "parent-origin": PARENT, zone: "example.com", ...o }).flatMap(([k, v]) => [`--${k}`, v]);
const build = (out: string, o?: Record<string, string>) => spawnSync("bun", ["scripts/build-sandbox-worker.ts", ...args(o), "--out", out], { cwd: pkg, encoding: "utf8" });

describe("#290 Sandbox の Worker の artifact", () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-sandbox-worker-"));
  let worker: { fetch(r: Request): Response };
  before(async () => {
    const r = build(dir);
    assert.equal(r.status, 0, r.stderr);
    worker = ((await import(pathToFileURL(join(dir, "worker.mjs")).href)) as { default: typeof worker }).default;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  const ask = async (url: string, init?: RequestInit) => {
    const r = worker.fetch(new Request(url, init));
    return { status: r.status, text: await r.text(), h: (n: string) => r.headers.get(n), all: [...r.headers.keys()].sort() };
  };
  const DEFAULT = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors ${PARENT}`;

  it("443 と 8443 のどちらでも、GET は page、HEAD は header だけを返す", async () => {
    for (const url of [URL_, `${PARENT}${PAGE}`]) {
      const r = await ask(url);
      assert.equal(r.status, 200);
      assert.ok(r.text.includes(`content="${PARENT}" data-own="${PARENT}:8443" data-inner="allow-scripts allow-forms"`));
      assert.equal(r.h("content-security-policy"), DEFAULT);
      assert.deepEqual([r.h("cache-control"), r.h("x-content-type-options"), r.h("referrer-policy"), r.h("content-type")], ["no-store, no-transform", "nosniff", "no-referrer", "text/html; charset=utf-8"]);
      assert.deepEqual(r.all, ["cache-control", "content-security-policy", "content-type", "referrer-policy", "x-content-type-options"]);
      const head = await ask(url, { method: "HEAD" });
      assert.deepEqual([head.status, head.text, head.h("content-security-policy")], [200, "", DEFAULT]);
    }
  });

  it("csp が 1 つで、Host の形の時だけ使う。重複・知らない項目・不正・長すぎる時は既定の制限", async () => {
    const q = (o: object) => encodeURIComponent(buildMcpAppCsp(o));
    const good = q({ connectDomains: ["https://api.example"] });
    assert.ok((await ask(`${URL_}?csp=${good}`)).h("content-security-policy")!.includes("connect-src https://api.example;"));
    for (const query of ["", "csp=", "csp", `csp=${good}&csp=${good}`, `csp=${good}&x=1`, `x=1&csp=${good}`, `CSP=${good}`, "csp=default-src%20*", `csp=${good}%3B%20script-src%20*`, `csp=${good}%0d%0aX-Other:1`, "csp=%zz", `csp=${q({ connectDomains: [PARENT, `${PARENT}:8443`, "https://*.example.com"] })}`, `csp=${"a".repeat(60_000)}`]) {
      const r = await ask(`${URL_}?${query}`);
      assert.deepEqual([r.status, r.h("content-security-policy")], [200, DEFAULT], query.slice(0, 60));
    }
  });

  it("他の path・host・scheme・method には page を返さない", async () => {
    for (const path of ["/", "/mcp-app-sandbox", "/mcp-app-sandbox/", "/mcp-app-sandbox/index.html/", "/mcp-app-sandbox/INDEX.html", "/mcp-app-sandbox/%69ndex.html", "/mcp-app-sandbox//index.html", "//mcp-app-sandbox/index.html", "/mcp-app-sandbox/../api/me", "/mcp-app-sandbox/x", "/api/me"]) {
      const r = await ask(`${PARENT}:8443${path}`);
      assert.deepEqual([r.status, r.text], [404, ""], path);
    }
    assert.equal((await ask(`http://web.example.com${PAGE}`)).status, 404);
    for (const host of ["other.example.com", "web.example.com.evil.example", "example.com"]) assert.equal((await ask(`https://${host}${PAGE}`)).status, 421, host);
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const r = await ask(URL_, { method });
      assert.deepEqual([r.status, r.text, r.h("allow")], [405, "", "GET, HEAD"], method);
    }
  });

  it("要求の cookie と認証の header は、答えに影響も反映もしない", async () => {
    const plain = await ask(URL_);
    const r = await ask(URL_, { headers: { cookie: "CF_Authorization=MARK", authorization: "MARK", origin: "https://evil.example" } });
    assert.deepEqual([r.text, r.all], [plain.text, plain.all]);
  });

  it("artifact に外への通信・log・環境の参照・秘密・build した場所が無く、同じ入力から同じ物が出来る", () => {
    const text = readFileSync(join(dir, "worker.mjs"), "utf8");
    assert.doesNotMatch(text, /console\.|process\.|globalThis|\brequire\(|\bimport\b|\benv\b|XMLHttpRequest|WebSocket|node:/);
    assert.equal(text.match(/\bfetch\b/g)?.length, 1, "fetch は handler の名前だけ");
    assert.ok(!text.includes(pkg) && !text.includes(tmpdir()));
    const again = mkdtempSync(join(tmpdir(), "bantou-sandbox-worker-"));
    try {
      assert.equal(build(again).status, 0);
      for (const f of ["worker.mjs", "wrangler.json", "SHA256SUMS"]) assert.equal(readFileSync(join(again, f), "utf8"), readFileSync(join(dir, f), "utf8"), f);
    } finally {
      rmSync(again, { recursive: true, force: true });
    }
  });

  it("配備の設定は専用の dir の route 1 つだけで、binding・log・workers.dev を持たない", () => {
    const w = JSON.parse(readFileSync(join(dir, "wrangler.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual(w.routes, [{ pattern: "https://web.example.com/mcp-app-sandbox/*", zone_name: "example.com" }]);
    assert.deepEqual([w.workers_dev, w.preview_urls, w.logpush, w.observability], [false, false, false, { enabled: false }]);
    assert.deepEqual(Object.keys(w).sort(), ["compatibility_date", "find_additional_modules", "logpush", "main", "name", "no_bundle", "observability", "preview_urls", "routes", "send_metrics", "workers_dev"]);
  });

  it("Web の path と重ならない", () => {
    const top = (d: string) => (existsSync(join(pkg, d)) ? readdirSync(join(pkg, d)).map((n) => n.replace(/\.[^.]+$/, "")) : []);
    for (const d of ["app/pages", "server", "server/routes", "public", "../ui/pages", "../ui/public"]) assert.ok(!top(d).includes("mcp-app-sandbox"), d);
  });

  it("誤った引数では作らない", () => {
    for (const o of [{ url: `${PARENT}${PAGE}` }, { url: "https://web.example.com:8443/index.html" }, { url: "https://web.example.com:8443/mcp-app-sandbox/" }, { url: "https://web.example.com:8443/api/index.html" }, { url: "http://127.0.0.1:1/mcp-app-sandbox/index.html" }, { url: `${URL_}?a=1` }, { "parent-origin": `${PARENT}/app` }, { zone: "other.example" }, { zone: "ample.com" }] as Record<string, string>[]) {
      const out = join(dir, "bad");
      assert.notEqual(build(out, o).status, 0, JSON.stringify(o));
      assert.ok(!existsSync(out));
    }
  });

  it("bantou-web の待ち受けと同じ答えになる", async () => {
    const html = readFileSync(join(pkg, "../ui/mcp-app/sandbox-proxy.html"), "utf8");
    const server = createServer(createMcpAppSandboxHandler({ url: URL_, parentOrigin: PARENT }, html));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as AddressInfo;
      for (const [method, path] of [["GET", PAGE], ["HEAD", PAGE], ["GET", `${PAGE}?csp=x&csp=y`], ["GET", "/mcp-app-sandbox/"], ["POST", PAGE]] as const) {
        const local = await new Promise<{ status: number; text: string; csp: unknown }>((resolve, reject) =>
          request({ host: "127.0.0.1", port, method, path, headers: { host: "web.example.com:8443" } }, (r) => {
            let text = "";
            r.on("data", (c) => (text += c)).on("end", () => resolve({ status: r.statusCode!, text, csp: r.headers["content-security-policy"] ?? null }));
          }).on("error", reject).end());
        const w = await ask(`${PARENT}:8443${path}`, { method });
        assert.deepEqual(local, { status: w.status, text: w.text, csp: w.h("content-security-policy") }, `${method} ${path}`);
      }
    } finally {
      server.close();
    }
  });

  it("外の Worker を使う Web は、親の origin で開いた画面にだけ URL を渡す。設定が無ければ渡さない", () => {
    assert.equal(mcpAppSandboxUrlFor("web.example.com"), null);
    useExternalMcpAppSandbox({ url: URL_, parentOrigin: PARENT });
    assert.equal(mcpAppSandboxUrlFor("web.example.com"), URL_);
    for (const host of ["web.example.com:8443", "other.example.com", undefined]) assert.equal(mcpAppSandboxUrlFor(host), null);
  });
});
