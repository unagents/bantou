import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { McpAppSandboxConfig } from "./config/web-config";
import { mcpAppSandboxPolicy } from "./mcp-app-sandbox-policy";

// MCP Apps の Sandbox の origin（docs/design/mcp-apps-web-settings.md 3 章）。Web の守り・API・静的 file とは別の待ち受けで、
// 答えるのは desktop と同じ proxy の page 1 枚だけ。秘密も利用者の情報も持たないので、認証の外に置く。

const ORIGIN_SLOT = '<meta name="mcp-app-host-origin" content="" data-own="" data-inner="" />';

/**
 * 内側の iframe の `sandbox`（仕様 2026-01-26 の `sandbox-resource-ready` の `sandbox` に当たる）。Web と host 名が同じ時だけ、page に固定する。
 * cookie は port で分かれないので、`allow-same-origin` を与えると View が Web の認証の cookie を読む・隠す・消す事ができる。
 * host 名が違う時は空で、page の既定（Desktop と同じ）になる。
 */
const innerSandbox = (config: McpAppSandboxConfig): string => (new URL(config.url).hostname === new URL(config.parentOrigin).hostname ? "allow-scripts allow-forms" : "");

export function createMcpAppSandboxHandler(config: McpAppSandboxConfig, proxyHtml: string): (req: IncomingMessage, res: ServerResponse) => void {
  const parts = proxyHtml.split(ORIGIN_SLOT);
  if (parts.length !== 2) throw new Error("Sandbox の page に親の origin を書く所が無い");
  const page = Buffer.from(parts.join(`<meta name="mcp-app-host-origin" content="${config.parentOrigin}" data-own="${new URL(config.url).origin}" data-inner="${innerSandbox(config)}" />`));
  const { hostname, pathname } = new URL(config.url);
  return (req, res) => {
    const refuse = (status: number, headers: Record<string, string> = {}) => void res.writeHead(status, { "cache-control": "no-store", "content-length": "0", ...headers }).end();
    // body は読まない。受ける method には要らず、残りは接続ごと捨てる
    if (req.method !== "GET" && req.method !== "HEAD") return refuse(405, { allow: "GET, HEAD", connection: "close" });
    // port は見ない（前段の中継が落とす事が在る）。cookie と Authorization は、host が同じなら必ず届くが、読まず、log にも出さない
    if (req.headers.host?.toLowerCase().replace(/:\d+$/, "") !== hostname) return refuse(421);
    const at = (req.url ?? "").indexOf("?");
    const path = at < 0 ? req.url : req.url!.slice(0, at);
    if (path !== pathname) return refuse(404);
    const csp = new URLSearchParams(at < 0 ? "" : req.url!.slice(at + 1)).getAll("csp");
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(page.length),
      "content-security-policy": mcpAppSandboxPolicy(csp.length === 1 ? csp[0] : undefined, config.parentOrigin),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // no-transform: 途中の配信が page に script を足さない様にする
      "cache-control": "no-store, no-transform",
    });
    res.end(req.method === "HEAD" ? undefined : page);
  };
}

let running: McpAppSandboxConfig | undefined;

/**
 * 待ち受けを始める。page は動的に読む: Nitro は `.html` を取り込んだ chunk の書き換えを止めるので、主の chunk に入ると Web の静的 file が 404 になる。
 * 待ち受けられなければ log に出し、Web はそのまま動く（App は表示しない）。
 */
export async function startMcpAppSandbox(config: McpAppSandboxConfig & { host: string }): Promise<Server> {
  const { default: proxyHtml } = await import("../../../ui/mcp-app/sandbox-proxy.html");
  const server = createServer(createMcpAppSandboxHandler(config, proxyHtml));
  server.on("error", (e: NodeJS.ErrnoException) => {
    running = undefined;
    console.error(`[mcp-app-sandbox] 待ち受けられない（${e.code ?? "unknown"}）。MCP App は表示しない`);
  });
  server.listen(config.port, config.host, () => void (running = config));
  server.on("close", () => void (running = undefined));
  return server;
}

/** 画面へ渡す Sandbox の URL。待ち受けていない時と、親の origin でない Host で開かれた画面には null（App は表示しない）。 */
export const mcpAppSandboxUrlFor = (host: string | undefined): string | null => (running && host?.toLowerCase() === new URL(running.parentOrigin).host ? running.url : null);
