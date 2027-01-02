import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { CODE, FORM_ID, STATE, startChain, type Chain } from "./utils/mcp-auth-chain";

const pkg = fileURLToPath(new URL("../..", import.meta.url));

describe("認証用の page の経路（#286）: Web → Center → 合成の MCP server", { timeout: 300_000 }, () => {
  let c: Chain;
  before(async () => {
    // WEB_BUILT=1: build 済みの .output をそのまま使う
    if (process.env.WEB_BUILT !== "1" || !existsSync(`${pkg}/.output/server/index.mjs`)) {
      const pj = createRequire(import.meta.url).resolve("nuxt/package.json");
      const bin = (JSON.parse(readFileSync(pj, "utf8")) as { bin: Record<string, string> }).bin.nuxt!;
      execFileSync(process.execPath, [resolve(dirname(pj), bin), "build"], { cwd: pkg, stdio: "pipe" });
    }
    c = await startChain();
  });
  after(async () => c?.close());

  /** path を直さない生の要求。 */
  const raw = (path: string, method = "GET", headers: Record<string, string> = c.headers) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((ok, ng) => {
      const u = new URL(c.web);
      const q = request({ host: u.hostname, port: u.port, path, method, headers }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
      });
      q.on("error", ng).end();
    });

  it("守りの内側: 共有鍵なし 403、JWT なし 401。先へ届かない", async () => {
    const p = `${c.prefix}/credential/form/${FORM_ID}`;
    assert.equal((await raw(p, "GET", {})).status, 403);
    assert.equal((await raw(p, "GET", { "x-bantou-proxy-key": c.headers["x-bantou-proxy-key"] })).status, 401);
    assert.deepEqual(c.upstream, []);
  });

  it("2 つの page の外は断る（SPA の 200 に落ちない）。先へ届かない", async () => {
    for (const p of [
      `${c.prefix}/mcp`, `${c.prefix}/credential/form/a/../../../mcp`, `${c.prefix}/credential/form/%2e%2e`, `${c.prefix}//credential/callback`, `${c.prefix}/credential%2fcallback`,
      `${c.prefix}/credential/callback/`, "/api/mcp-auth/common/nope/credential/callback", "/api/mcp-auth/session/p1/nope/credential/callback", "/api/mcp-auth", "/api/mcp-auth/", "/api/mcp-auth/x",
    ]) assert.equal((await raw(p)).status, 404, p);
    for (const m of ["HEAD", "OPTIONS"]) assert.equal((await raw(`${c.prefix}/credential/callback`, m)).status, 405, m);
    assert.equal((await raw(`${c.prefix}/credential/callback`, "POST")).status, 403); // Origin なし
    assert.equal((await raw(`${c.prefix}/credential/callback`, "POST", { ...c.headers, origin: c.web })).status, 405);
    assert.deepEqual(c.upstream, []);
  });

  it("form と callback が届き、header が保たれ、2 度目は先の 400 がそのまま返る", async () => {
    const f = await raw(`${c.prefix}/credential/form/${FORM_ID}`);
    assert.equal(f.status, 200);
    assert.match(String(f.headers["content-security-policy"]), /form-action http:\/\/127\.0\.0\.1:\d+, sandbox allow-forms allow-popups allow-popups-to-escape-sandbox; script-src 'none'.* frame-ancestors 'self'$/);
    assert.equal(f.headers["cache-control"], "no-store");
    assert.equal(f.headers["referrer-policy"], "no-referrer");
    assert.equal((await raw(`${c.prefix}/credential/form/${FORM_ID}`)).status, 400);
    const back = `${c.prefix}/credential/callback?code=${CODE}&state=${STATE}`;
    assert.equal((await raw(`${c.prefix}/credential/callback?code=${CODE}&state=unknown`)).status, 400);
    assert.equal((await raw(back)).status, 200);
    assert.equal((await raw(back)).status, 400);
  });

  it("先が不通でも Center が不通でも 502 で、どの log にも form の id・code・state が無い", async () => {
    const q = `credential/callback?code=${CODE}&state=${STATE}`;
    assert.equal((await raw(`/api/mcp-auth/common/down/${q}`)).status, 502);
    await c.stopCenter();
    const r = await raw(`${c.prefix}/${q}`);
    assert.equal(r.status, 502);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.ok(c.logs.center.includes("mcp-auth callback") && c.logs.web.includes("mcp-auth"), "log を採れていない");
    for (const [where, text] of Object.entries(c.logs)) for (const m of [FORM_ID, CODE, STATE]) assert.ok(!text.includes(m), `${where} の log に ${m}`);
  });
});
