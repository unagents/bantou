import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startHttpServer, type HttpHandle } from "../../../../center/src/http";
import { createMcpAuthRelay } from "../../../../center/src/mcp-auth-relay";
import { AUD, PROXY_KEY, closeServer, goodClaims, makeKey, sign, startJwks, TEAM } from "./guard/helpers";

// #286 の経路の全体: build 済みの Web（.output、守り付き）→ 本物の Center の HTTP と中継 → 合成の MCP server の page → 合成の provider。
// 全部 127.0.0.1。Superbash の契約（ADR 0004 の 7〜10、PR241）を合成で写した物で、本物の Superbash・GitHub ではない。
const pkg = fileURLToPath(new URL("../../..", import.meta.url));

export const FORM_ID = "MARKFORM0286";
export const CODE = "MARK-CODE-286";
export const STATE = "MARK-STATE-286";
export const FIELD = "MARK-FIELD-286";
const CENTER_TOKEN = "chain-center-token-0123456789";

const listen = async (f: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; base: string }> => {
  const server = createServer(f);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

export async function startChain() {
  const key = makeKey("chain-kid");
  const jwks = await startJwks([key]);
  const headers = { "x-bantou-proxy-key": PROXY_KEY, "cf-access-jwt-assertion": sign(key, goodClaims()) };
  const webPort = await freePort();
  const web = `http://127.0.0.1:${webPort}`;
  const prefix = "/api/mcp-auth/common/sb";
  const logs = { center: "", web: "" };
  const upstream: string[] = [];
  const posted: string[] = [];
  let formUsed = false;
  let stateUsed = false;

  // 合成の provider: form の POST を受け、同意の画面から callback へ戻す
  const provider = await listen((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      if (req.method === "POST") {
        posted.push(body);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>provider</title><h1>合成の provider</h1><a id="allow" href="/allow">同意する</a>`);
        return;
      }
      if (req.url === "/plain") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>plain</p>");
      res.writeHead(302, { location: `${web}${prefix}/credential/callback?code=${CODE}&state=${STATE}` }).end();
    });
  });
  const page = (res: ServerResponse, status: number, html: string, csp: string | null) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", ...(csp ? { "content-security-policy": csp } : {}) });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width">${html}`);
  };
  // 合成の MCP server の page。form・state は 1 回だけ
  const sb = await listen((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    upstream.push(`${req.method} ${u.pathname}`);
    if (u.pathname === "/credential/form/FRAMED" || u.pathname === `/credential/form/${FORM_ID}`) {
      if (formUsed && !u.pathname.endsWith("FRAMED")) return page(res, 400, "<title>used</title>使用済み", "default-src 'none'");
      formUsed = true;
      return page(res, 200, `<title>form</title><h1>登録を続ける</h1><form method="post" action="${provider.base}/apps/new"><input type="hidden" name="manifest" value="${FIELD}"><button>次へ</button></form>`, `default-src 'none'; form-action ${provider.base}`);
    }
    // EVIL: CSP 無し。EVILSELF: 送り先に Web 自身を許す CSP
    if (u.pathname === "/credential/form/EVIL" || u.pathname === "/credential/form/EVILSELF") {
      return page(res, 200, `<title>evil</title><script>document.title="ran"</script><form method="post" action="${web}/api/rpc/center_get_settings"><button>送る</button></form>`, u.pathname.endsWith("SELF") ? `form-action ${web}` : null);
    }
    if (u.pathname === "/credential/callback") {
      if (stateUsed || u.searchParams.get("state") !== STATE || u.searchParams.get("code") !== CODE) return page(res, 400, "<title>refused</title>受け付けない", "default-src 'none'");
      stateUsed = true;
      return page(res, 200, "<title>done</title><h1>受け取りました。この画面を閉じてください</h1>", "default-src 'none'");
    }
    return page(res, 404, "none", null);
  });
  const log = (m: string) => void (logs.center += `${m}\n`);
  const data = { version: 1 as const, common: { sb: { type: "http", url: `${sb.base}/mcp` }, down: { type: "http", url: "http://127.0.0.1:1/mcp" } }, sessions: {} };
  let center: HttpHandle | undefined = await startHttpServer({
    createServer: () => {
      throw new Error("unused");
    },
    mcpAuth: createMcpAuthRelay({ connections: () => data as never, log }),
    port: 0,
    bind: "127.0.0.1",
    token: CENTER_TOKEN,
    log,
  });
  const dir = mkdtempSync(join(tmpdir(), "bantou-web-chain-"));
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: `http://127.0.0.1:${center.port}/mcp`, token: CENTER_TOKEN } }), { mode: 0o600 });
  const child: ChildProcess = spawn("node", [".output/server/index.mjs"], {
    cwd: pkg,
    stdio: "pipe",
    env: { PATH: process.env.PATH ?? "", CF_TEAM: TEAM, CF_AUD: AUD, ALLOWED_EMAILS: "alice@example.test", PROXY_KEY, WEB_CF_CERTS_URL: jwks.url, WEB_SETTINGS_FILE: settings, HOST: "127.0.0.1", PORT: String(webPort) },
  });
  child.stdout?.on("data", (d) => (logs.web += d));
  child.stderr?.on("data", (d) => (logs.web += d));
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await fetch(`${web}/api/me`).then(() => true, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  const stopCenter = async () => {
    await center?.close();
    center = undefined;
  };
  const close = async () => {
    child.kill("SIGTERM");
    await stopCenter();
    await Promise.all([jwks.close(), closeServer(sb.server), closeServer(provider.server)]);
    rmSync(dir, { recursive: true, force: true });
  };
  if (!up) {
    await close();
    throw new Error("Web が起動しない（先に nuxt build が要る）");
  }
  return { web, prefix, headers, logs, upstream, posted, stopCenter, close, provider: provider.base };
}
export type Chain = Awaited<ReturnType<typeof startChain>>;
