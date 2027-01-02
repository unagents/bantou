import { createMcpAppSandboxAnswer, type McpAppSandboxOrigins } from "../server/utils/mcp-app-sandbox-page";

// MCP Apps の Sandbox の page を配る Cloudflare の Worker（docs/ops/web-setup/mcp-app-sandbox.md）。
// binding、env、fetch、log を使わない。答えは要求の method と URL だけで決まり、header は読まない。
export function createSandboxWorker(origins: McpAppSandboxOrigins, proxyHtml: string): { fetch(request: Request): Response } {
  const answer = createMcpAppSandboxAnswer(origins, proxyHtml);
  return {
    fetch(request) {
      const url = new URL(request.url);
      const r = url.protocol === "https:" ? answer({ method: request.method, hostname: url.hostname, pathname: url.pathname, query: url.search.slice(1) }) : { status: 404, headers: { "cache-control": "no-store" }, body: null };
      return new Response(r.body, { status: r.status, headers: r.headers });
    },
  };
}
