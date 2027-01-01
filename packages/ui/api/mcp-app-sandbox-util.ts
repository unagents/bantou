// The Sandbox of the MCP Apps host (docs/design/mcp-apps-host.md chapter 6; specification 2026-01-26 "Sandbox proxy" and
// "Host Behavior"). Pure: no import, so a test can load it without the `~` alias (Nuxt / Tauri).
//
// The policy is built here from the resource's `_meta.ui.csp` and travels two ways: in the `csp` query of the proxy's URL (what
// serves the proxy answers it as the Content-Security-Policy header, which the View cannot remove) and as a <meta> in front of
// the View's HTML (kept as a second layer for a sandbox origin that does not set the header).

/** `_meta.ui.csp` of a UI resource. */
export interface McpAppCsp { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }

// One CSP source: scheme://host[:port][/path]. Anything else (a keyword, a quote, `;`, `,`, a space, a bare scheme) is dropped: a
// declared value must not be able to add a directive or a keyword such as 'unsafe-eval'. Dropping only restricts (allowed by the spec).
const SOURCE = /^(?:https?|wss?):\/\/(?:\*\.)?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::(?:\d{1,5}|\*))?(?:\/[A-Za-z0-9._~!$&()*+=:@%/-]*)?$/;

/** The declared domains that are usable as CSP sources, in order, without repeats. */
export function mcpAppCspSources(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const v of list) if (typeof v === "string" && v.length <= 2048 && SOURCE.test(v) && !out.includes(v)) out.push(v);
  return out;
}

/** The policy for a View. Without `csp` it is the specification's restrictive default (plus frame-src / base-uri / object-src). */
export function buildMcpAppCsp(csp: unknown): string {
  const c = (csp && typeof csp === "object" ? csp : {}) as Record<string, unknown>;
  const res = mcpAppCspSources(c.resourceDomains);
  const conn = mcpAppCspSources(c.connectDomains);
  const frame = mcpAppCspSources(c.frameDomains);
  const base = mcpAppCspSources(c.baseUriDomains);
  const withRes = (...fixed: string[]) => [...fixed, ...res].join(" ");
  return [
    "default-src 'none'",
    `script-src ${withRes("'self'", "'unsafe-inline'")}`,
    `style-src ${withRes("'self'", "'unsafe-inline'")}`,
    `img-src ${withRes("'self'", "data:")}`,
    ...(res.length ? [`font-src ${res.join(" ")}`] : []),
    `media-src ${withRes("'self'", "data:")}`,
    `connect-src ${conn.length ? conn.join(" ") : "'none'"}`,
    `frame-src ${frame.length ? frame.join(" ") : "'none'"}`,
    `base-uri ${base.length ? base.join(" ") : "'self'"}`,
    "object-src 'none'",
  ].join("; ");
}

/**
 * The View's HTML with the policy in front. The doctype and the <meta> come before everything of the resource, so no markup of
 * the resource (a comment, an early <script>) can come before the policy; the resource's own doctype / <html> / <head> that
 * follow are merged by the HTML parser.
 */
export function mcpAppHtmlWithCsp(html: string, policy: string): string {
  const attr = policy.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${attr}">${html}`;
}

const site = (url: string): { scheme: string; site: string } | null => {
  try {
    const u = new URL(url);
    return { scheme: u.protocol.toLowerCase(), site: `${u.protocol}//${u.host}`.toLowerCase() };
  } catch {
    return null;
  }
};
const NOT_A_SANDBOX = ["javascript:", "data:", "blob:", "about:", "file:"];

/**
 * The URL of the outer iframe: the sandbox proxy with the policy in its `csp` query. null = no View can be shown here: no sandbox
 * URL is provided, it is not a URL, or it is the Host's own origin (the specification requires a different origin).
 * `opaque` (the web, #290): the page is served under the Host's address but runs in an opaque origin (the answer's CSP `sandbox` and
 * `MCP_APP_SANDBOX_OPAQUE` on the iframe), so the Host's own address is accepted.
 */
export function mcpAppSandboxSrc(sandboxUrl: string | null | undefined, hostUrl: string, policy: string, opaque = false): string | null {
  if (!sandboxUrl) return null;
  const s = site(sandboxUrl);
  const h = site(hostUrl);
  if (!s || !h || (s.site === h.site && !opaque) || NOT_A_SANDBOX.includes(s.scheme)) return null;
  const u = new URL(sandboxUrl);
  u.hash = "";
  u.search = `${u.search ? `${u.search}&` : "?"}csp=${encodeURIComponent(policy)}`;
  return u.href;
}

/** The `sandbox` attribute of the outer iframe: of a sandbox with an origin of its own, and of one in an opaque origin (never `allow-same-origin`). */
export const MCP_APP_SANDBOX = "allow-scripts allow-same-origin";
export const MCP_APP_SANDBOX_OPAQUE = "allow-scripts";

/** Shown where a View would be, when `mcpAppSandboxSrc` answers null. */
export const MCP_APP_NO_SANDBOX_TEXT = "この環境では UI を表示できない（UI を隔離する別 origin が用意されていない）";
