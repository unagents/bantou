import { mcpAppSandboxPolicy } from "./mcp-app-sandbox-policy";

// MCP Apps の Sandbox の答え（docs/design/mcp-apps-web-settings.md 3 章）。Node にも Worker にも依存しない。
// bantou-web の待ち受け（mcp-app-sandbox.ts）と Cloudflare の Worker（sandbox-worker/）が、同じ物を使う。

export interface McpAppSandboxOrigins {
  /** page の公開の URL。 */
  readonly url: string;
  /** Web の公開の origin。埋め込めるのはここだけ。 */
  readonly parentOrigin: string;
}
export interface McpAppSandboxRequest {
  readonly method: string;
  /** 要求の host 名（port なし）。 */
  readonly hostname: string | undefined;
  readonly pathname: string;
  /** 先頭の `?` を除いた query。無ければ空。 */
  readonly query: string;
}
export interface McpAppSandboxAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

const ORIGIN_SLOT = '<meta name="mcp-app-host-origin" content="" data-own="" data-inner="" />';
/** query の上限。policy（16 KiB まで）を全て %xx にした長さに、`csp=` を足した程度。 */
const MAX_QUERY = 49_200;

/**
 * 内側の iframe の `sandbox`（仕様 2026-01-26 の `sandbox-resource-ready` の `sandbox` に当たる）。Web と host 名が同じ時だけ、page に固定する。
 * cookie は port で分かれないので、`allow-same-origin` を与えると View が Web の認証の cookie を読む・隠す・消す事ができる。
 * host 名が違う時は空で、page の既定（Desktop と同じ）になる。
 */
const innerSandbox = (o: McpAppSandboxOrigins): string => (new URL(o.url).hostname === new URL(o.parentOrigin).hostname ? "allow-scripts allow-forms" : "");

/** `csp` が 1 つだけの query の値。無い・重複・他の項目・長すぎる時は undefined（既定の制限になる）。 */
function onlyCsp(query: string): string | undefined {
  if (query.length > MAX_QUERY) return undefined;
  const all = [...new URLSearchParams(query)];
  return all.length === 1 && all[0]![0] === "csp" ? all[0]![1] : undefined;
}

/**
 * 1 枚の page だけを答える関数を作る。`proxyHtml` は packages/ui/mcp-app/sandbox-proxy.html。
 * cookie と Authorization は受け取らない（呼ぶ側も渡さない）。
 */
export function createMcpAppSandboxAnswer(origins: McpAppSandboxOrigins, proxyHtml: string): (req: McpAppSandboxRequest) => McpAppSandboxAnswer {
  const parts = proxyHtml.split(ORIGIN_SLOT);
  if (parts.length !== 2) throw new Error("Sandbox の page に親の origin を書く所が無い");
  const own = new URL(origins.url);
  const page = parts.join(`<meta name="mcp-app-host-origin" content="${origins.parentOrigin}" data-own="${own.origin}" data-inner="${innerSandbox(origins)}" />`);
  const refuse = (status: number, headers: Record<string, string> = {}): McpAppSandboxAnswer => ({ status, headers: { "cache-control": "no-store", ...headers }, body: null });
  return (req) => {
    if (req.method !== "GET" && req.method !== "HEAD") return refuse(405, { allow: "GET, HEAD" });
    if (req.hostname?.toLowerCase() !== own.hostname) return refuse(421);
    if (req.pathname !== own.pathname) return refuse(404);
    return {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": mcpAppSandboxPolicy(onlyCsp(req.query), origins.parentOrigin),
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        // no-transform: 途中の配信が page に script を足さない様にする
        "cache-control": "no-store, no-transform",
      },
      body: req.method === "HEAD" ? null : page,
    };
  };
}
