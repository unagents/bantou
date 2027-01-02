/**
 * 認証用の form を自動で送る許可（#286。契約は docs/adr/0002-auth-form-auto-submit.md）。
 * 接続の設定に送り先が書いてあり、`mcpAppAuthPage` が利用者へ渡した form だけに、1 回・60 秒の許可を残す。
 */
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { ownedBy, ownerOf, type McpAppCaller, type McpAppOwner } from "./mcp-app-settings.js";
import { effectiveRaw, type ConnectionsData } from "./mcp-connections.js";
import { autoSubmitOriginsOf } from "./mcp-server-def.js";

/** Web backend が「画面からの通常の移動」と確かめた時だけ付ける header と、その唯一の値。 */
export const WEB_NAVIGATION_HEADER = "x-bantou-web-navigation";
export const WEB_NAVIGATION_VALUE = "document";
export const MCP_AUTH_GRANT_MS = 60_000;
export const MCP_AUTH_MAX_GRANTS = 64;
/** form を送る固定の script（全文は docs/design/mcp-auth-relay.md 4 章）。MCP server が書いた hash は信じず、これと比べる。 */
export const MCP_AUTH_SUBMIT_HASH = "'sha256-cytxaE+UVJEWtKzan2hICgZ3B1+neBxFGR0aku6tBE4='";

/** form の page を指す物（検査済みの経路）。 */
export interface McpAuthFormRef {
  session?: string;
  name: string;
  page: string;
}
export interface McpAuthGrants {
  /** 渡した form の許可を残す。接続の設定に送り先が無い時と、数の上限の時は残さない（手動になる）。 */
  give(form: McpAuthFormRef, caller: McpAppCaller): void;
  /** 許可を取り出して消す。合わない要求でも消える。返すのは許された送り先の origin で、許可が無ければ空。 */
  take(form: McpAuthFormRef, caller: McpAppCaller | undefined): readonly string[];
}

export function createMcpAuthGrants(deps: { connections: () => ConnectionsData; now?: () => number }): McpAuthGrants {
  const now = deps.now ?? (() => performance.now());
  const grants = new Map<string, { owner: McpAppOwner; hash: string; until: number }>();
  const keyOf = (f: McpAuthFormRef): string => JSON.stringify([f.session ?? null, f.name, f.page]);
  const connection = (f: McpAuthFormRef) => {
    const raw = effectiveRaw(deps.connections(), f.session)[f.name];
    return { origins: autoSubmitOriginsOf(raw), hash: createHash("sha256").update(JSON.stringify(raw) ?? "").digest("hex") };
  };
  return {
    give(form, caller) {
      const t = now();
      for (const [k, g] of grants) if (g.until <= t) grants.delete(k);
      const owner = ownerOf(caller);
      const c = connection(form);
      if (owner && c.origins.length && grants.size < MCP_AUTH_MAX_GRANTS) grants.set(keyOf(form), { owner, hash: c.hash, until: t + MCP_AUTH_GRANT_MS });
    },
    take(form, caller) {
      const key = keyOf(form);
      const g = grants.get(key);
      if (!g) return [];
      grants.delete(key);
      if (!caller || g.until <= now() || !ownedBy(g.owner, caller)) return [];
      const c = connection(form);
      return c.hash === g.hash ? c.origins : [];
    },
  };
}

/**
 * MCP server の CSP が、固定の script だけを動かし、許された origin の 1 つだけへ送る物なら、重ねる CSP を返す。違えば undefined。
 * 同じ名前の directive が重なる物・policy が複数の物は、読み違えない様に断る。
 */
export function autoSubmitCsp(csp: string | null, origins: readonly string[]): string | undefined {
  if (!csp || csp.includes(",")) return undefined;
  const d = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (!name) continue;
    if (d.has(name.toLowerCase())) return undefined;
    d.set(name.toLowerCase(), values);
  }
  const script = d.get("script-src");
  const to = d.get("form-action");
  if (d.has("script-src-elem") || d.has("script-src-attr") || script?.length !== 1 || script[0] !== MCP_AUTH_SUBMIT_HASH) return undefined;
  if (to?.length !== 1 || !origins.includes(to[0]!)) return undefined;
  return `sandbox allow-forms allow-scripts; default-src 'none'; script-src ${MCP_AUTH_SUBMIT_HASH}; form-action ${to[0]}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
}

/**
 * form の page を MCP server から読む。redirect は追わない。navigation = 通常の移動と確かめた要求で、その印の 2 つの header を足す。
 * fetch は使わない: node の fetch は `Sec-Fetch-Mode: cors` を必ず付けるので、印を送れず、印を見る MCP server は手動の page も断る。
 */
export function getForm(url: URL, signal: AbortSignal, navigation: boolean): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      { method: "GET", agent: false, signal, headers: { accept: "text/html", ...(navigation ? { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } : {}) } },
      (res) => {
        const headers = new Headers();
        for (const k of ["content-type", "content-security-policy"]) {
          const v = res.headers[k];
          if (typeof v === "string") headers.set(k, v);
        }
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            res.on("data", (b: Buffer) => c.enqueue(new Uint8Array(b)));
            res.on("end", () => c.close());
            res.on("error", (e) => c.error(e));
          },
          cancel: () => void res.destroy(),
        });
        const status = res.statusCode ?? 502;
        // 本文を持てない status に本文を渡すと、Response が投げる（node）
        resolve(new Response([204, 205, 304].includes(status) ? null : body, { status, headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
