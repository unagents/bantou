// 認証用の page の中継（#286、mcp-auth-relay.ts）を、本物の http.ts と独立の合成 server で確かめる。値は全て合成。
import assert from "node:assert/strict";
import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { startHttpServer, type HttpHandle } from "../src/http.js";
import { createMcpAuthRelay, MCP_AUTH_CSP, MCP_AUTH_FORM_CSP, MCP_AUTH_MAX_BYTES, openInNewTab } from "../src/mcp-auth-relay.js";
import type { ConnectionsData } from "../src/mcp-connections.js";

const TOKEN = "test-token-0123456789";
const FORM = "MARKFORM0286";
const CODE = "MARK-CODE-286";
const STATE = "MARK-STATE-286";
const FORM_CSP = "default-src 'none'; form-action https://provider.invalid";
const auth = { authorization: `Bearer ${TOKEN}` };

const seen: { method: string; url: string; headers: IncomingMessage["headers"] }[] = [];
const logs: string[] = [];
let answer: { status: number; headers: Record<string, string>; body: string };
const upstream = createServer((req, res) => {
  seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
  res.writeHead(answer.status, answer.headers).end(answer.body);
});
let center: HttpHandle;

before(async () => {
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const data = {
    version: 1,
    common: {
      sb: { type: "http", url: `${at}/mcp`, headers: { "X-Secret": "conn-secret" } },
      deep: { type: "http", url: `${at}/tools/mcp/?a=1` },
      old: { transport: "http", url: `${at}/mcp`, auth: { secret: "k" } },
      local: { command: "node", args: ["x.js"] },
      sse: { type: "sse", url: `${at}/sse` },
      down: { type: "http", url: "http://127.0.0.1:1/mcp" },
    },
    sessions: { p1: { only: { type: "http", url: `${at}/p1/mcp` }, sb: null } },
  } as unknown as ConnectionsData;
  const log = (m: string) => void logs.push(m);
  center = await startHttpServer({
    createServer: () => { throw new Error("unused"); },
    mcpAuth: createMcpAuthRelay({ connections: () => data, log }),
    clientKeys: { identify: (h: string | undefined) => (h === "Bearer mcp-key" ? { kind: "mcp", id: "key-1" } : undefined) } as never,
    port: 0, bind: "127.0.0.1", token: TOKEN, log,
  });
});
after(async () => {
  await center.close();
  upstream.closeAllConnections();
  upstream.close();
});
beforeEach(() => {
  seen.length = 0;
  logs.length = 0;
  answer = { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": FORM_CSP, "cache-control": "no-store", "referrer-policy": "no-referrer", "set-cookie": "a=b", "x-other": "1" }, body: "<form>page</form>" };
});

/** path を書き換えない生の要求（fetch は `..` や `//` を直してしまう）。 */
const raw = (path: string, method = "GET", headers: Record<string, string> = auth) =>
  new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((resolve, reject) => {
    const q = request({ host: "127.0.0.1", port: center.port, path, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    q.on("error", reject).end();
  });
const noMarks = () => {
  const text = logs.join("\n");
  for (const m of [FORM, CODE, STATE, "conn-secret", "<form>"]) assert.ok(!text.includes(m), `log に ${m} が在る: ${text}`);
};

test("form と callback だけが、登録済みの接続の隣の page へ届く。header は必要な物だけ", async () => {
  const f = await raw(`/mcp-auth/common/sb/credential/form/${FORM}?x=1`, "GET", { ...auth, cookie: "CF_Authorization=jwt", "x-forwarded-for": "1.2.3.4" });
  assert.equal(f.status, 200);
  assert.equal(f.body, '<base target="_blank"><form>page</form>');
  assert.equal(f.headers["content-security-policy"], `${FORM_CSP}, ${MCP_AUTH_FORM_CSP}`);
  assert.equal(f.headers["cache-control"], "no-store");
  assert.equal(f.headers["referrer-policy"], "no-referrer");
  assert.equal(f.headers["set-cookie"], undefined);
  assert.equal(f.headers["x-other"], undefined);
  const c = await raw(`/mcp-auth/common/old/credential/callback?code=${CODE}&state=${STATE}%2B`);
  assert.equal(c.status, 200);
  assert.equal(c.body, "<form>page</form>", "callback の page は変えない");
  assert.equal(c.headers["content-security-policy"], `${FORM_CSP}, ${MCP_AUTH_CSP}`);
  await raw("/mcp-auth/common/deep/credential/callback");
  await raw(`/mcp-auth/session/p1/only/credential/form/${FORM}`);
  assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), [
    `GET /credential/form/${FORM}`,
    `GET /credential/callback?code=${CODE}&state=${STATE}%2B`,
    "GET /tools/credential/callback",
    `GET /p1/credential/form/${FORM}`,
  ]);
  for (const s of seen) for (const h of ["authorization", "cookie", "x-forwarded-for", "x-secret"]) assert.equal(s.headers[h], undefined, h);
  noMarks();
});

test("他の path・method・未登録・別の範囲・http でない接続は断り、先へ届かない", async () => {
  const id = `credential/form/${FORM}`;
  for (const p of [
    "common/sb/mcp", "common/sb/credential", "common/sb/credential/form/", `common/sb/${id}/`, `common/sb/${id}/x`, "common/sb/credential/form/a-b",
    `common/sb/credential/form/../../mcp`, "common/sb/credential/form/%2e%2e", `common/sb/credential%2fform/${FORM}`, `common/sb//${id}`,
    // bun の node:http は `..` を畳んだ形を渡す。畳んだ後の path を同じ形と比べるので、通るのは許された page だけ
    ...(process.versions.bun ? [] : [`common/../common/sb/${id}`]),
    `common/http:%2f%2fevil.invalid/${id}`, `sb/${id}`, `session/sb/${id}`,
    `common/nope/${id}`, `common/only/${id}`, `session/p1/sb/${id}`, `common/local/${id}`, `common/sse/${id}`, `common/__proto__/${id}`, `common/constructor/${id}`,
  ]) {
    const r = await raw(`/mcp-auth/${p}`);
    assert.equal(r.status, 404, p);
    assert.match(String(r.headers["content-security-policy"]), /sandbox/, p);
  }
  for (const m of ["POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) assert.equal((await raw(`/mcp-auth/common/sb/${id}`, m)).status, 405, m);
  assert.equal((await raw(`/mcp-auth/common/sb/credential/callback?code=${"x".repeat(5000)}`)).status, 414);
  assert.equal(seen.length, 0);
  noMarks();
});

test("認証が無い・違う要求は 401、道具用の鍵は 403", async () => {
  const p = `/mcp-auth/common/sb/credential/form/${FORM}`;
  assert.equal((await raw(p, "GET", {})).status, 401);
  assert.equal((await raw(p, "GET", { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await raw(p, "GET", { authorization: "Bearer mcp-key" })).status, 403);
  assert.equal(seen.length, 0);
  noMarks();
});

test("先の CSP が無くても script と同じ origin を禁じる", async () => {
  answer = { status: 200, headers: { "content-type": "text/html" }, body: "<script>1</script>" };
  const r = await raw(`/mcp-auth/common/sb/credential/form/${FORM}`);
  assert.equal(r.headers["content-security-policy"], `default-src 'none', ${MCP_AUTH_FORM_CSP}; form-action 'none'`);
  assert.equal(r.headers["cache-control"], "no-store");
});

test("先の CSP が form の送り先を host まで決めていなければ、送信を閉じる。決めていればそのまま", async () => {
  const cspOf = async (csp: string, page = `form/${FORM}`) => {
    answer = { status: 200, headers: { "content-type": "text/html", "content-security-policy": csp }, body: "x" };
    const r = await raw(`/mcp-auth/common/sb/credential/${page}`);
    assert.equal(r.status, 200, csp);
    return String(r.headers["content-security-policy"]);
  };
  for (const open of ["default-src 'none'", "default-src 'none'; form-action *", "form-action https:", "form-action 'self'", "form-action https://*.invalid", "form-action https://a.invalid https:", "form-action *; form-action https://a.invalid", "x-form-action https://a.invalid"])
    assert.equal(await cspOf(open), `${open}, ${MCP_AUTH_FORM_CSP}; form-action 'none'`);
  for (const limited of [FORM_CSP, "form-action 'none'", "Form-Action https://a.invalid:8443/x http://127.0.0.1:1", "default-src 'none', form-action https://a.invalid"])
    assert.equal(await cspOf(limited), `${limited}, ${MCP_AUTH_FORM_CSP}`);
  assert.equal(await cspOf("default-src 'none'", "callback?code=1&state=2"), `default-src 'none', ${MCP_AUTH_CSP}; form-action 'none'`);
});

test("先の 4xx は page のまま渡し、redirect・page でない物・大き過ぎる物・不通は 502。どれも値を log に残さない", async () => {
  const cb = `/mcp-auth/common/sb/credential/callback?code=${CODE}&state=${STATE}`;
  answer = { status: 400, headers: { "content-type": "text/html" }, body: `page ${CODE}` };
  assert.equal((await raw(cb)).status, 400);
  answer = { status: 302, headers: { location: "http://evil.invalid/", "content-type": "text/html" }, body: "" };
  const red = await raw(cb);
  assert.equal(red.status, 502);
  assert.equal(red.headers.location, undefined);
  answer = { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
  assert.equal((await raw(cb)).status, 502);
  answer = { status: 200, headers: { "content-type": "text/html" }, body: "x".repeat(MCP_AUTH_MAX_BYTES + 1) };
  assert.equal((await raw(cb)).status, 502);
  assert.equal(seen.length, 4);
  assert.equal((await raw(`/mcp-auth/common/down/credential/callback?code=${CODE}&state=${STATE}`)).status, 502);
  noMarks();
});

test("form の page の既定の開き先は新しい tab。head の先頭、無ければ doctype の後、どちらも無ければ先頭に置く", () => {
  const b = '<base target="_blank">';
  assert.equal(openInNewTab('<!doctype html><html><head><meta charset="utf-8"><base target="_self"></head>'), `<!doctype html><html><head>${b}<meta charset="utf-8"><base target="_self"></head>`);
  assert.equal(openInNewTab('<HEAD lang="a"><p>'), `<HEAD lang="a">${b}<p>`);
  assert.equal(openInNewTab("<!DOCTYPE html><header>x</header>"), `<!DOCTYPE html>${b}<header>x</header>`);
  assert.equal(openInNewTab("<p>"), `${b}<p>`);
});
