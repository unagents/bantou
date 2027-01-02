// The auth pages of a registered MCP connection, relayed by the web backend (#286, docs/design/mcp-auth-relay.md): the browser's
// `GET /api/mcp-auth/...` goes to the center's `/mcp-auth/...` with the center's token, and the page comes back as it is.
// Only the two pages pass (the form and the callback); the center decides where they are read from. The query of the callback
// (`code`, `state`) and the id of the form are secrets of one registration: nothing of the request, the answer or an error is logged.

import { centerUrl } from "./events.ts";
import { isWebSubject, WEB_SUBJECT_HEADER } from "./graphql-guard.ts";
import type { Target } from "./settings.ts";

export const MCP_AUTH_WEB_PREFIX = "/api/mcp-auth/";
export const MCP_AUTH_MAX_QUERY = 4096;
const TIMEOUT_MS = 20_000;
/** The raw path, neither decoded nor normalized: `%`, `..`, `//` and a trailing `/` do not fit. The same shape as the center's. */
const ROUTE = /^\/api\/mcp-auth\/((?:common|session\/[A-Za-z0-9_-]+)\/[A-Za-z0-9_-]+\/credential\/(?:form\/[A-Za-z0-9]{1,128}|(callback)))$/;
/** What the center puts on every auth page. An answer without it is not one (an older center, a refusal of the token). */
const CENTER_MARK = "sandbox allow-forms";
const PASSED = ["content-type", "content-security-policy", "cache-control", "referrer-policy", "x-content-type-options"];

/** Tells the center that the request is a plain navigation of the screen (docs/adr/0002). Set by the backend only, with the one value. */
export const WEB_NAVIGATION_HEADER = "x-bantou-web-navigation";
type BrowserHeaders = Record<string, string | string[] | undefined>;
/**
 * What the browser says a request for a form is, by its Fetch Metadata.
 * - "refused": it says it is not a navigation in a tab (a fetch, an iframe, an image), or that it is a prefetch or a prerender. The form is good
 *   for one read, so such a request must not reach the center or the MCP server.
 * - "screen": a navigation started by a page of this Web: the exact values. `Sec-Fetch-User` is not looked at (WebKit does not send it).
 * - "other": any other navigation (typed, a link of another site), and a browser that does not say. Opened as always, sent by hand.
 */
export function authNavigation(h: BrowserHeaders): "screen" | "other" | "refused" {
  if (["sec-purpose", "purpose", "x-purpose", "x-moz"].some((k) => h[k] !== undefined)) return "refused";
  const mode = h["sec-fetch-mode"];
  const dest = h["sec-fetch-dest"];
  if ((mode !== undefined && mode !== "navigate") || (dest !== undefined && dest !== "document")) return "refused";
  return mode && dest && h["sec-fetch-site"] === "same-origin" ? "screen" : "other";
}

export interface McpAuthPage {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const page = (status: number, text: string): McpAuthPage => ({
  status,
  headers: {
    "content-type": "text/plain; charset=utf-8",
    "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  },
  body: text,
});
const FAILED = "認証の画面を読めませんでした。bantou の画面に戻って、登録をやり直してください。";

export interface McpAuthRelayOptions {
  getTarget: () => Promise<Target | undefined>;
  fetch?: typeof fetch;
  log?: { warn(msg: string): void };
}
export interface McpAuthRelay {
  /**
   * One request of the browser. `rawUrl` is the request target as it came (path and query). Never throws.
   * `from`: the headers of the browser (judged here, none is passed on) and the subject of the verified web user.
   */
  get(method: string, rawUrl: string, from?: { headers: BrowserHeaders; subject?: string }): Promise<McpAuthPage>;
}

export function createMcpAuthRelay(opts: McpAuthRelayOptions): McpAuthRelay {
  const doFetch = opts.fetch ?? fetch;
  return {
    async get(method, rawUrl, from) {
      if (method !== "GET") {
        const r = page(405, "method not allowed");
        return { ...r, headers: { ...r.headers, allow: "GET" } };
      }
      const at = rawUrl.indexOf("?");
      const m = ROUTE.exec(at < 0 ? rawUrl : rawUrl.slice(0, at));
      if (!m) return page(404, "not found");
      const query = m[2] !== undefined && at >= 0 ? rawUrl.slice(at + 1) : "";
      if (query.length > MCP_AUTH_MAX_QUERY) return page(414, "query too long");
      const kind = m[2] === undefined ? authNavigation(from?.headers ?? {}) : "other";
      if (kind === "refused") return page(403, "この要求では認証の画面を開けません。");
      const subject = kind === "screen" ? from?.subject : undefined;
      try {
        const target = await opts.getTarget();
        if (!target) return page(503, FAILED);
        const url = centerUrl(target.url, ["mcp-auth", ...m[1]!.split("/")]);
        url.search = query;
        const res = await doFetch(url, {
          method: "GET",
          redirect: "manual",
          headers: {
            ...(target.token ? { authorization: `Bearer ${target.token}` } : {}),
            ...(isWebSubject(subject) ? { [WEB_SUBJECT_HEADER]: subject, [WEB_NAVIGATION_HEADER]: "document" } : {}),
          },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!(res.headers.get("content-security-policy") ?? "").includes(CENTER_MARK) || (res.status >= 300 && res.status < 400)) {
          await res.body?.cancel().catch(() => {});
          opts.log?.warn(`mcp-auth: center が認証の page を返さない (HTTP ${res.status})`);
          return page(502, FAILED);
        }
        const headers: Record<string, string> = {};
        for (const k of PASSED) {
          const v = res.headers.get(k);
          if (v !== null) headers[k] = v;
        }
        return { status: res.status, headers, body: await res.text() };
      } catch {
        // the text of the error can name the URL (and its query): not read
        opts.log?.warn("mcp-auth: center につながらない");
        return page(502, FAILED);
      }
    },
  };
}
