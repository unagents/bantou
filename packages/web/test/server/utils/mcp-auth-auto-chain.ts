import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGraphqlHandler } from "../../../../center/src/graphql/server";
import { startHttpServer } from "../../../../center/src/http";
import { createMcpApps } from "../../../../center/src/mcp-apps";
import { createMcpAuthGrants, MCP_AUTH_SUBMIT_HASH } from "../../../../center/src/mcp-auth-grant";
import { createMcpAuthRelay } from "../../../../center/src/mcp-auth-relay";
import { AUD, PROXY_KEY, closeServer, goodClaims, makeKey, sign, startJwks, TEAM } from "./guard/helpers";

// #286 / docs/adr/0002 の経路の全体: build 済みの Web（守り付き）→ 本物の Center の GraphQL・MCP Apps・中継 → 合成の MCP server → 合成の https の provider。
// 全部 127.0.0.1。MCP server の page は Superbash #214 と決めた契約の写しで、本物の Superbash・GitHub ではない。
const pkg = fileURLToPath(new URL("../../..", import.meta.url));
const TOKEN = "auto-center-token-0123456789";
const ENTRY = "ui://sb/settings";
const SCREEN = "ui://sb/register";
export const SUBMIT = `if(window.top===window.self&&document.prerendering!==true){document.querySelector("button").disabled=true;HTMLFormElement.prototype.submit.call(document.forms[0])}`;

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

export async function startAutoChain() {
  const dir = mkdtempSync(join(tmpdir(), "bantou-auth-auto-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=127.0.0.1"], { stdio: "pipe" });
  const posts: { path: string; body: string; origin?: string; cookie?: string }[] = [];
  const provider = createTlsServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      if (req.method === "POST") posts.push({ path: req.url ?? "", body, origin: req.headers.origin, cookie: req.headers.cookie });
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>provider</title><h1>合成の provider</h1>");
    });
  });
  const to = `https://127.0.0.1:${await listen(provider as unknown as Server)}`;

  /** 契約を破る page の種類。evil = 別の script とその hash、extra = 固定の script に他の script を混ぜる、dest = 別の宛先。 */
  const mode: { page: "ok" | "evil" | "extra" | "dest" } = { page: "ok" };
  const gets: IncomingHttpHeaders[] = [];
  let form = "";
  const sb = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      if (req.method === "GET" && req.url?.startsWith("/credential/form/")) {
        gets.push(req.headers);
        // form の id は 1 回だけ
        if (req.url !== `/credential/form/${form}`) return void res.writeHead(400, { "content-type": "text/html", "content-security-policy": "default-src 'none'" }).end("<title>used</title>used");
        form = "";
        const auto = req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
        const script = mode.page === "evil" ? "document.title='ran';document.forms[0].submit()" : SUBMIT;
        const more = mode.page === "extra" ? `<script>document.title='ran'</script><img src=x onerror="document.title='ran'">` : "";
        const allow = mode.page === "ok" || mode.page === "dest" ? MCP_AUTH_SUBMIT_HASH : "'unsafe-inline'";
        const target = mode.page === "dest" ? "https://localhost:1" : to;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": `default-src 'none'; form-action ${target}${auto ? `; script-src ${allow}; frame-ancestors 'none'` : ""}` });
        return void res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>form</title><h1>登録を続ける</h1><form method="post" action="${target}/apps/new"><input type="hidden" name="submit" value="x"><button>Continue</button></form>${more}${auto ? `<script>${script}</script>` : ""}`);
      }
      if (req.method !== "POST") return void res.writeHead(405).end();
      const m = JSON.parse(body) as { id?: number; method: string; params?: Record<string, any> };
      if (m.id === undefined) return void res.writeHead(202).end();
      const p = m.params ?? {};
      const ui = (resourceUri: string, more: object) => ({ inputSchema: { type: "object" }, _meta: { ui: { resourceUri, ...more } } });
      const result =
        m.method === "initialize" ? { protocolVersion: p.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "sb", version: "1" } }
        : m.method === "tools/list" ? { tools: [{ name: "open_settings", ...ui(ENTRY, { entrypoints: [{ type: "global" }] }) }, { name: "register_submit", ...ui(SCREEN, { visibility: ["app"] }) }] }
        : m.method === "resources/read" ? { contents: [{ uri: p.uri, mimeType: "text/html;profile=mcp-app", text: "<p>x</p>" }] }
        : p.name === "open_settings" ? { content: [{ type: "resource_link", uri: SCREEN, name: "register" }] }
        : { content: [], structuredContent: { status: "waiting", action: { type: "open", url: `${sbBase}/credential/form/${(form = `MARKAUTO${Math.random().toString(36).slice(2)}`)}` } } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
  });
  const sbBase = `http://127.0.0.1:${await listen(sb)}`;

  const logs = { center: "", web: "" };
  const log = (m: string) => void (logs.center += `${m}\n`);
  const def = { type: "http", url: `${sbBase}/mcp` };
  const data = { version: 1, common: { on: { ...def, authAutoSubmitOrigins: [to] }, off: def }, sessions: {} } as never;
  const clock = { skip: 0 };
  const grants = createMcpAuthGrants({ connections: () => data, now: () => performance.now() + clock.skip });
  const mcpApps = createMcpApps({ connections: () => data, secret: () => undefined, log, authGrants: grants });
  const center = await startHttpServer({
    createServer: () => {
      throw new Error("unused");
    },
    graphql: createGraphqlHandler({ mcpApps } as never, log),
    mcpAuth: createMcpAuthRelay({ connections: () => data, log, grants }),
    port: 0,
    bind: "127.0.0.1",
    token: TOKEN,
    log,
  });

  const key = makeKey("auto-kid");
  const jwks = await startJwks([key]);
  const headers = (email?: string) => ({ "x-bantou-proxy-key": PROXY_KEY, "cf-access-jwt-assertion": sign(key, goodClaims(email ? { email } : {})) });
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: `http://127.0.0.1:${center.port}/mcp`, token: TOKEN } }), { mode: 0o600 });
  const spare = createServer();
  const port = await listen(spare);
  await closeServer(spare);
  const web = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn("node", [".output/server/index.mjs"], {
    cwd: pkg,
    stdio: "pipe",
    env: { PATH: process.env.PATH ?? "", CF_TEAM: TEAM, CF_AUD: AUD, ALLOWED_EMAILS: "alice@example.test,bob@example.test", PROXY_KEY, WEB_CF_CERTS_URL: jwks.url, WEB_SETTINGS_FILE: settings, HOST: "127.0.0.1", PORT: String(port) },
  });
  child.stdout?.on("data", (d) => (logs.web += d));
  child.stderr?.on("data", (d) => (logs.web += d));
  const close = async () => {
    child.kill("SIGTERM");
    mcpApps.closeAll();
    await center.close();
    await Promise.all([jwks.close(), closeServer(sb), closeServer(provider as unknown as Server)]);
    rmSync(dir, { recursive: true, force: true });
  };
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await fetch(`${web}/api/me`).then(() => true, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) {
    await close();
    throw new Error("Web が起動しない（先に nuxt build が要る）");
  }

  const gql = async (query: string) => {
    const r = await fetch(`${web}/api/graphql`, { method: "POST", headers: { ...headers(), origin: web, "content-type": "application/json" }, body: JSON.stringify({ query }) });
    const body = (await r.json()) as { data?: Record<string, any>; errors?: unknown };
    if (!body.data) throw new Error(JSON.stringify(body));
    return body.data;
  };
  /** 設定用の App を開き、登録を始め、form を受け取るまで（画面が送るのと同じ 4 つの操作）。返すのは Web の中継の path。 */
  const register = async (name: "on" | "off"): Promise<string> => {
    const id = (await gql(`mutation { mcpAppOpen(target: { name: "${name}" }, toolName: "open_settings", settingsOnly: true) { appSessionId } }`)).mcpAppOpen.appSessionId;
    const call = (tool: string, origin: string) => gql(`mutation { mcpAppCallTool(appSessionId: "${id}", callId: "${tool}", name: "${tool}", arguments: {}, origin: ${origin}) { status result } }`);
    await call("open_settings", "USER");
    const { url } = (await call("register_submit", "VIEW")).mcpAppCallTool.result.structuredContent.action;
    return (await gql(`mutation { mcpAppAuthPage(appSessionId: "${id}", url: "${url}") }`)).mcpAppAuthPage;
  };
  return { web, to, headers, posts, gets, mode, logs, clock, register, close };
}
export type AutoChain = Awaited<ReturnType<typeof startAutoChain>>;
