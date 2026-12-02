import { createHash, timingSafeEqual } from "node:crypto";

// center の http の口の決まり（path・上限・Host の検査・Bearer の比べ方）。口の実体は Nitro の route（server/routes）と
// src/http-handlers.ts、待受は入口側の src/http-serve.ts。ここは純な定数と関数だけを置く（入口と Nitro の両方が読む）

export const MCP_PATH = "/mcp";
/** session（master-cap）向けの MCP 窓口。認証は session ごとの使い捨て token + header X-Bantou-Session。 */
export const EVENTS_PATH = "/events";
export const SESSION_MCP_PATH = "/mcp/session";
/** GraphQL の endpoint（graphql/server.ts）。認証は token か client の鍵（client-keys.ts）。 */
export const GRAPHQL_PATH = "/graphql";
/** 統括の道具だけを出す口。割り当てた session にだけ（呼び出しの度に判定）。認証は /mcp/session と同じ session token。 */
export const OWNER_HEADER = "x-bantou-session";
export const SESSION_NAME = /^[A-Za-z0-9_-]+$/;
/** core の SSE に流す keep-alive コメントの間隔。 */
export const SSE_KEEPALIVE_MS = 15_000;
/** 重複スラッシュを 1 つにし、末尾の / を除く（`//mcp`・`/mcp/` を `/mcp` として扱う）。 */
export function normalizePath(p: string): string {
  const q = p.replace(/\/{2,}/g, "/");
  return q.length > 1 && q.endsWith("/") ? q.slice(0, -1) : q;
}

export const STATUS_LINE_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/status-line$/;
export const HOOK_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/hook$/;
export const CORE_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/(output|input|resize|attachments)$/;
/** POST ボディの上限。 */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** リクエストが無いまま放置された session を閉じるまでの時間（30 分）。 */
export const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
/** 同時に保持する session 数の上限。超えたら新規 initialize を 503 で断る。 */
export const MAX_SESSIONS = 32;
/** 放置 session の掃除間隔。 */
export const SWEEP_INTERVAL_MS = 60 * 1000;

/** wildcard bind か（どのホスト名宛でも受ける待受）。 */
const isWildcard = (bind: string): boolean => bind === "" || bind === "0.0.0.0" || bind === "::";

/** loopback だけに待ち受ける bind か。 */
const isLoopback = (bind: string): boolean => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(bind);

/**
 * DNS rebinding 対策で許可する Host ヘッダ値と Origin。bind が wildcard 以外ならその名前も許可する。
 * loopback 以外に bind する時は別ホストから届く前提なので、Host / Origin の絞り込みはせず null を返す（Bearer token で守る）。
 */
export function allowedHostsFor(bind: string, port: number): { hosts: string[]; origins: string[] } | null {
  if (!isLoopback(bind)) return null;
  const names = ["127.0.0.1", "localhost", "[::1]"];
  if (!isWildcard(bind)) names.push(bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind);
  const hosts = [...new Set(names)].map((n) => `${n}:${port}`);
  return { hosts, origins: hosts.map((h) => `http://${h}`) };
}

/** Authorization ヘッダが `Bearer <token>` で token と一致するか（定時間比較）。 */
export function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(token));
}

/** 応答本文から理由を取り出す（JSON は error / error.message、他は先頭 200 文字、本文が無ければ statusMessage）。 */
export const httpReason = (body: string, statusMessage: string): string => {
  let text = body;
  try {
    const j = JSON.parse(body) as { error?: unknown };
    if (typeof j.error === "string") text = j.error;
    else if (j.error && typeof (j.error as { message?: unknown }).message === "string") text = (j.error as { message: string }).message;
  } catch {
    // JSON でなければ本文そのまま
  }
  text = text.replace(/\s+/g, " ").trim().slice(0, 200);
  return text || statusMessage || "(no reason)";
};

