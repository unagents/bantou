import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createMcpAppSandboxAnswer, type McpAppSandboxOrigins } from "./mcp-app-sandbox-page";

// MCP Apps の Sandbox の origin（docs/design/mcp-apps-web-settings.md 3 章）。Web の守り・API・静的 file とは別の待ち受けで、
// 答えるのは desktop と同じ proxy の page 1 枚だけ。秘密も利用者の情報も持たないので、認証の外に置く。

export function createMcpAppSandboxHandler(config: McpAppSandboxOrigins, proxyHtml: string): (req: IncomingMessage, res: ServerResponse) => void {
  const answer = createMcpAppSandboxAnswer(config, proxyHtml);
  return (req, res) => {
    const url = req.url ?? "";
    const at = url.indexOf("?");
    // port は見ない（前段の中継が落とす事が在る）。cookie と Authorization は、host が同じなら必ず届くが、読まず、log にも出さない
    const r = answer({ method: req.method ?? "", hostname: req.headers.host?.replace(/:\d+$/, ""), pathname: at < 0 ? url : url.slice(0, at), query: at < 0 ? "" : url.slice(at + 1) });
    // 受けない method の body は読まず、残りは接続ごと捨てる
    res.writeHead(r.status, { ...r.headers, ...(r.body !== null ? { "content-length": String(Buffer.byteLength(r.body)) } : req.method === "HEAD" ? {} : { "content-length": "0" }), ...(r.status === 405 ? { connection: "close" } : {}) });
    res.end(r.body ?? undefined);
  };
}

let running: McpAppSandboxOrigins | undefined;

/** page を外（Cloudflare の Worker）が配る時: 待ち受けず、画面へ URL だけを渡す。 */
export const useExternalMcpAppSandbox = (config: McpAppSandboxOrigins): void => void (running = config);

/**
 * 待ち受けを始める。page は動的に読む: Nitro は `.html` を取り込んだ chunk の書き換えを止めるので、主の chunk に入ると Web の静的 file が 404 になる。
 * 待ち受けられなければ log に出し、Web はそのまま動く（App は表示しない）。
 */
export async function startMcpAppSandbox(config: McpAppSandboxOrigins & { host: string; port: number }): Promise<Server> {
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

/** 画面へ渡す Sandbox の URL。設定が無い・待ち受けていない時と、親の origin でない Host で開かれた画面には null（App は表示しない）。 */
export const mcpAppSandboxUrlFor = (host: string | undefined): string | null => (running && host?.toLowerCase() === new URL(running.parentOrigin).host ? running.url : null);
