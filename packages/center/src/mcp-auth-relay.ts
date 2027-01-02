/**
 * 認証用の page の中継（#286。契約は docs/design/mcp-auth-relay.md）。
 * 登録済みの MCP 接続の `GET credential/form/<id>` と `GET credential/callback` だけを読む。
 * - 宛先は接続の設定からだけ決める。要求から受けるのは、接続の名前（と session 名）・form の id・callback の query だけ。
 * - redirect は追わない。接続の header・鍵と、呼び出し元の header は送らない。
 * - 接続名と status だけを log に出す。form の id・query・本文・先の error の文は出さない。
 */
import type { McpAppCaller } from "./mcp-app-settings.js";
import { autoSubmitCsp, getForm, type McpAuthGrants } from "./mcp-auth-grant.js";
import { effectiveRaw, type ConnectionsData } from "./mcp-connections.js";
import { isLegacyConnection, isStdioDef } from "./mcp-server-def.js";

export const MCP_AUTH_PREFIX = "/mcp-auth/";
export const MCP_AUTH_TIMEOUT_MS = 15_000;
export const MCP_AUTH_MAX_BYTES = 256 * 1024;
export const MCP_AUTH_MAX_QUERY = 4096;

/**
 * 先の CSP に必ず重ねる制限（複数の CSP は全部が効く）。この page は Web の画面と同じ origin で開くので、先の CSP が無い・緩い時も
 * script を動かさず、`sandbox`（allow-same-origin なし）で Web の API を同じ origin として呼べなくする。
 */
export const MCP_AUTH_CSP = "sandbox allow-forms; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export interface McpAuthReply {
  status: number;
  headers: Record<string, string>;
  body: string;
}
export interface McpAuthRoute {
  session?: string;
  name: string;
  /** 接続の URL の隣に作る path（固定の語と検査済みの id だけ）。 */
  page: string;
  callback: boolean;
}

const ROUTE = /^\/mcp-auth\/(?:common|session\/([A-Za-z0-9_-]+))\/([A-Za-z0-9_-]+)\/credential\/(?:form\/([A-Za-z0-9]{1,128})|(callback))$/;

/** 正規化も復号もしない生の path を見る。`%`・`..`・`//`・末尾の `/` は形に合わない。 */
export function parseMcpAuthPath(rawPath: string): McpAuthRoute | undefined {
  const m = ROUTE.exec(rawPath);
  if (!m) return undefined;
  return { ...(m[1] !== undefined ? { session: m[1] } : {}), name: m[2], page: m[3] !== undefined ? `credential/form/${m[3]}` : "credential/callback", callback: m[4] !== undefined };
}

const FAILED = "認証の画面を読めませんでした。bantou の画面に戻って、登録をやり直してください。";
const pageReply = (status: number, text: string): McpAuthReply => ({ status, headers: safeHeaders("text/plain; charset=utf-8", null), body: text });

/**
 * 先の CSP が form の送り先を host まで決めているか。`form-action` は `default-src` を継がないので、無ければどこへでも送れる。
 * 1 つの policy の中では最初の `form-action` だけが効く。
 */
function limitsForms(csp: string): boolean {
  return csp.split(",").some((policy) => {
    const d = policy.split(";").map((x) => x.trim().split(/\s+/)).find((x) => x[0]!.toLowerCase() === "form-action");
    return d !== undefined && d.slice(1).every((v) => v.toLowerCase() === "'none'" || /^https?:\/\/(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::\d+)?(?:\/\S*)?$/i.test(v));
  });
}

/** auto = 自動で送る page に重ねる CSP（autoSubmitCsp）。無ければ script を動かさない。 */
function safeHeaders(type: string, csp: string | null, auto?: string): Record<string, string> {
  const own = auto ?? (csp && limitsForms(csp) ? MCP_AUTH_CSP : `${MCP_AUTH_CSP}; form-action 'none'`);
  return {
    "content-type": type,
    "content-security-policy": csp ? `${csp}, ${own}` : `default-src 'none', ${own}`,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
}

export const mcpAuthNotFound = (): McpAuthReply => pageReply(404, "not found");
export const mcpAuthMethodNotAllowed = (): McpAuthReply => {
  const r = pageReply(405, "method not allowed");
  return { ...r, headers: { ...r.headers, allow: "GET" } };
};

/** 登録済みの http の接続の URL から、最後の segment（MCP の endpoint）を page に替えた URL。 */
function pageUrl(data: ConnectionsData, route: McpAuthRoute): URL | undefined {
  const raw = effectiveRaw(data, route.session)[route.name];
  if (!raw || (isLegacyConnection(raw) ? raw.transport !== "http" : isStdioDef(raw) || raw.type !== "http")) return undefined;
  let base: URL;
  try {
    base = new URL(String(raw.url));
  } catch {
    return undefined;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return undefined;
  const dir = base.pathname.replace(/\/+$/, "").replace(/[^/]*$/, "");
  return new URL(`${base.origin}${dir || "/"}${route.page}`);
}

const FORM_URL = /^https?:\/\/[A-Za-z0-9.:[\]-]+(?:\/[A-Za-z0-9._~-]+)*\/credential\/form\/([A-Za-z0-9]{1,128})$/;

/** 道具の結果の中の、form の URL の形の文字列（`structuredContent` だけを見る）。 */
export function formUrlsIn(result: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (typeof v === "string") {
      if (v.length <= 2048 && FORM_URL.test(v)) out.push(v);
    } else if (typeof v === "object" && v !== null && depth < 8) for (const x of Object.values(v)) walk(x, depth + 1);
  };
  const r = result as { isError?: unknown; structuredContent?: unknown } | null | undefined;
  if (r && !r.isError) walk(r.structuredContent, 0);
  return out;
}

/**
 * form の URL を、Web から見た中継の path にする（#286 の T5）。この接続の form の page そのものか、MCP server が外部の入口を
 * 知っている時の、この Web（webOrigin）のこの接続の中継の URL だけ。どちらも文字列の完全一致で、違えば undefined。
 */
export function authPagePath(data: ConnectionsData, target: { session?: string; name: string }, url: string, webOrigin?: string): string | undefined {
  const m = FORM_URL.exec(url);
  if (!m) return undefined;
  const scope = target.session === undefined ? "common" : `session/${target.session}`;
  const path = `${MCP_AUTH_PREFIX}${scope}/${target.name}/credential/form/${m[1]}`;
  const route = parseMcpAuthPath(path);
  const own = route && pageUrl(data, route);
  if (!own) return undefined;
  const web = `/api${path}`;
  return url === own.href || (webOrigin !== undefined && url === webOrigin + web) ? web : undefined;
}

/** 上限までの本文。超えたら undefined（残りは読まない）。 */
async function readCapped(res: Response): Promise<string | undefined> {
  if (!res.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MCP_AUTH_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(value);
  }
}

export interface McpAuthRelayDeps {
  /** その時の接続の設定。呼ぶたびに読み直す。 */
  connections: () => ConnectionsData;
  log?: (m: string) => void;
  timeoutMs?: number;
  /** form を自動で送る許可（docs/adr/0002）。無ければ常に手動。 */
  grants?: McpAuthGrants;
}
/** navigator = Web が「画面からの通常の移動」と確かめた要求の利用者。確かめていなければ渡さない。 */
export type McpAuthRelay = (route: McpAuthRoute, query: string, navigator?: McpAppCaller) => Promise<McpAuthReply>;

export function createMcpAuthRelay(deps: McpAuthRelayDeps): McpAuthRelay {
  return async (route, query, navigator) => {
    const done = (r: McpAuthReply, why = ""): McpAuthReply => {
      deps.log?.(`mcp-auth ${route.callback ? "callback" : "form"}: 接続 ${route.name} → ${r.status}${why && ` (${why})`}`);
      return r;
    };
    if (query.length > MCP_AUTH_MAX_QUERY) return done(pageReply(414, "query too long"));
    const url = pageUrl(deps.connections(), route);
    if (!url) return done(mcpAuthNotFound(), "対象の接続が無い");
    if (route.callback) url.search = query;
    // 合わない要求でも、許可はここで消える
    const origins = route.callback ? [] : (deps.grants?.take(route, navigator) ?? []);
    try {
      const signal = AbortSignal.timeout(deps.timeoutMs ?? MCP_AUTH_TIMEOUT_MS);
      const res = route.callback ? await fetch(url, { method: "GET", redirect: "manual", headers: { accept: "text/html" }, signal }) : await getForm(url, signal, origins.length > 0);
      const type = res.headers.get("content-type") ?? "";
      // 1xx・3xx と、page でない応答は渡さない（Location も渡さない）
      if (res.status < 200 || (res.status >= 300 && res.status < 400) || !/^text\/(html|plain)\s*(;|$)/i.test(type)) {
        await res.body?.cancel().catch(() => {});
        return done(pageReply(502, FAILED), "page でない応答");
      }
      const body = await readCapped(res);
      if (body === undefined) return done(pageReply(502, FAILED), "大きすぎる");
      const csp = res.headers.get("content-security-policy");
      const auto = origins.length && res.status === 200 && /^text\/html\s*(;|$)/i.test(type) ? autoSubmitCsp(csp, origins) : undefined;
      return done({ status: res.status, headers: safeHeaders(type, csp, auto), body }, auto && "自動の送信");
    } catch {
      // error の文は URL を含み得るので読まない
      return done(pageReply(502, FAILED), "つながらない");
    }
  };
}
