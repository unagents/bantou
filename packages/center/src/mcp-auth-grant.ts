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
  /** 渡した form の許可を残す。接続の設定に送り先が無い時と、数の上限の時は残さない（手動になる）。返す関数で、その許可だけを取り消す。 */
  give(form: McpAuthFormRef, caller: McpAppCaller): () => void;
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
      if (!owner || !c.origins.length || grants.size >= MCP_AUTH_MAX_GRANTS) return () => {};
      const key = keyOf(form);
      const grant = { owner, hash: c.hash, until: t + MCP_AUTH_GRANT_MS };
      grants.set(key, grant);
      return () => {
        if (grants.get(key) === grant) grants.delete(key);
      };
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

/** MCP server の答え。本文は read を呼ぶまで読まない。read か drop のどちらかを必ず呼ぶ。 */
export interface FormAnswer {
  status: number;
  type: string;
  csp: string | null;
  /** 上限までの本文。超えたら接続を切って undefined。途中で切れた・時間切れは投げる。 */
  read(): Promise<string | undefined>;
  drop(): void;
}

/**
 * form の page を MCP server から読む。redirect は追わない。navigation = 通常の移動と確かめた要求で、その印の 2 つの header を足す。
 * 読み方は runtime で分ける（どちらも test/mcp-auth-auto.test.ts が node と bun で確かめる）。
 * - node: fetch は `Sec-Fetch-Mode: cors` を必ず付けるので使えない。印を送れず、印を見る MCP server は手動の page も断る。
 * - bun: fetch は付けない。node:http の方は、答えない相手の時間切れが効かず、途中でやめても接続が切れない（bun 1.3.13）。
 */
export const getForm = (url: URL, signal: AbortSignal, navigation: boolean, maxBytes: number): Promise<FormAnswer> => {
  const headers = { accept: "text/html", ...(navigation ? { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } : {}) };
  return process.versions.bun ? getByFetch(url, signal, headers, maxBytes) : getByHttp(url, signal, headers, maxBytes);
};

/** fetch で読む。header は渡した物に、runtime が付ける物が足される。 */
export async function getByFetch(url: URL, signal: AbortSignal, headers: Record<string, string>, maxBytes: number): Promise<FormAnswer> {
  // bun の fetch は、本文を cancel しても接続を切らず、残りを全部 memory へ読み続ける（1.3.13）。やめる時は要求ごと中止する
  const stop = new AbortController();
  const res = await fetch(url, { method: "GET", redirect: "manual", headers, signal: AbortSignal.any([signal, stop.signal]) });
  return {
    status: res.status,
    type: res.headers.get("content-type") ?? "",
    csp: res.headers.get("content-security-policy"),
    async read() {
      if (!res.body) return "";
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks).toString("utf8");
        size += value.byteLength;
        if (size > maxBytes) {
          stop.abort();
          return undefined;
        }
        chunks.push(value);
      }
    },
    drop: () => stop.abort(),
  };
}

function getByHttp(url: URL, signal: AbortSignal, headers: Record<string, string>, maxBytes: number): Promise<FormAnswer> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      { method: "GET", agent: false, signal, headers },
      (res) => {
        const one = (k: "content-type" | "content-security-policy"): string | null => {
          const v: unknown = res.headers[k];
          return typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : null;
        };
        // 読み始める前の切断で process を落とさない。読む側は for await が投げる
        res.on("error", () => {});
        resolve({
          status: res.statusCode ?? 0,
          type: one("content-type") ?? "",
          csp: one("content-security-policy"),
          async read() {
            const chunks: Buffer[] = [];
            let size = 0;
            // 1 つずつ取り出すので、読まない分は socket で止まる。途中で抜けると接続も切れる
            for await (const c of res as AsyncIterable<Buffer>) {
              size += c.byteLength;
              if (size > maxBytes) return void req.destroy();
              chunks.push(c);
            }
            if (!res.complete) throw new Error("途中で切れた");
            return Buffer.concat(chunks).toString("utf8");
          },
          drop: () => void req.destroy(),
        });
      },
    );
    req.on("error", reject);
    // 切り替えの申し出（101）は page ではない
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("upgrade"));
    });
    req.end();
  });
}
