// GitHub への HTTP の共通部（#225）。秘密の値（token）を message・log に出さないための入口をここに集める。
// 投げる Error の message は、ここで組んだ決まった文と、GitHub の応答の決まった項目（message・status・retry-after）だけで作る。
// 応答の本文・fetch の Error・cause はそのまま混ぜない（成功の本文には token が入る）。
import type { Logger } from "../../log.js";
import { RepoError } from "../contract.js";

export const GITHUB_WEB_BASE = "https://github.com";
export const GITHUB_API_BASE = "https://api.github.com";
/** REST の版（docs.github.com の「API Versions」）。 */
export const GITHUB_API_VERSION = "2022-11-28";
/** GitHub は User-Agent の無い要求を断る。利用者・設置を表す値は入れない。 */
export const GITHUB_USER_AGENT = "bantou-center";

/** fetch の形（test が差し替える）。 */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Response>;

/** GitHub の接続の共通の設定。client id と slug は center の設定から渡す（code に埋めない。設計 16 節 D5）。 */
export interface GithubAppOptions {
  /** GitHub App の client id。 */
  clientId: string;
  /** GitHub App の slug（install の URL に使う）。 */
  appSlug: string;
  /** 既定 `https://github.com`（device flow・token の更新・install の URL・git の URL）。 */
  webBase?: string;
  /** 既定 `https://api.github.com`。 */
  apiBase?: string;
  /** 既定は global の fetch。 */
  fetch?: FetchLike;
  /** 今の時刻（ms）。既定 Date.now。 */
  now?: () => number;
  /** 待ち。既定 setTimeout。 */
  sleep?: (ms: number) => Promise<void>;
  /** log の出し先（秘密の値は渡さない）。既定は出さない。 */
  log?: Logger;
}

export interface ResolvedGithubOptions {
  clientId: string;
  appSlug: string;
  webBase: string;
  apiBase: string;
  fetch: FetchLike;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
}

const trimSlash = (s: string): string => s.replace(/\/+$/, "");

export function resolveGithubOptions(o: GithubAppOptions): ResolvedGithubOptions {
  if (!o.clientId) throw new RepoError("failed", "GitHub App の client id が設定されていない");
  return {
    clientId: o.clientId,
    appSlug: o.appSlug,
    webBase: trimSlash(o.webBase ?? GITHUB_WEB_BASE),
    apiBase: trimSlash(o.apiBase ?? GITHUB_API_BASE),
    fetch: o.fetch ?? ((url, init) => fetch(url, init)),
    now: o.now ?? Date.now,
    sleep: o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    log: o.log ?? (() => {}),
  };
}

/** GitHub の token の形（ghu_・ghr_・ghp_・gho_・ghs_・github_pat_）を伏せる。GitHub の message を文に入れる時の念のための守り。 */
export function redactSecrets(text: string): string {
  return text.replace(/\b(gh[a-z]_[A-Za-z0-9_]{4,}|github_pat_[A-Za-z0-9_]{4,})/g, "***");
}

/** GitHub の応答の message（文字列の時だけ）。長い物は切り、token の形は伏せる。 */
export function githubMessage(body: unknown): string {
  const m = (body as { message?: unknown } | null)?.message;
  if (typeof m !== "string" || !m) return "";
  return redactSecrets(m).replace(/\s+/g, " ").slice(0, 200);
}

/** 本文を JSON として読む。読めなければ null（本文は捨てる）。 */
export async function readJson(res: Response): Promise<unknown> {
  try {
    return JSON.parse(await res.text());
  } catch {
    return null;
  }
}

/** 上限（rate limit・secondary rate limit）の応答か。403・429 のどちらでも来る。 */
function isRateLimited(res: Response, body: unknown): boolean {
  if (res.status !== 403 && res.status !== 429) return false;
  if (res.status === 429) return true;
  if (res.headers.get("retry-after")) return true;
  if (res.headers.get("x-ratelimit-remaining") === "0") return true;
  return /rate limit/i.test(githubMessage(body));
}

function rateLimitError(res: Response): RepoError {
  const retry = res.headers.get("retry-after");
  const reset = res.headers.get("x-ratelimit-reset");
  let when = "";
  if (retry && /^\d+$/.test(retry)) when = `（retry-after: ${retry} 秒）`;
  else if (reset && /^\d+$/.test(reset)) when = `（${new Date(Number(reset) * 1000).toISOString()} 以降に再試行）`;
  return new RepoError("failed", `GitHub の API の上限に達した${when}`);
}

/** 失敗の応答を RepoError にする。what は「何をしていたか」の決まった文。forbiddenHint は 403 の時に足す文。 */
export function apiError(res: Response, body: unknown, what: string, forbiddenHint = ""): RepoError {
  if (isRateLimited(res, body)) return rateLimitError(res);
  const msg = githubMessage(body);
  const tail = msg ? `: ${msg}` : "";
  switch (res.status) {
    case 401:
      return new RepoError("needs_reauth", `${what}: GitHub が token を受け付けなかった（接続し直しが要る）`);
    case 403:
      return new RepoError("forbidden", `${what}: 権限が足りない${forbiddenHint}${tail}`);
    case 404:
      return new RepoError("not_found", `${what}: 見つからない・見えない${tail}`);
    default:
      return new RepoError("failed", `${what}: GitHub が ${res.status} を返した${tail}`);
  }
}

export interface ApiResult {
  res: Response;
  body: unknown;
}

/** token つきで REST を 1 回呼ぶ。通信の失敗は RepoError("failed")（元の Error は混ぜない）。 */
export async function apiRequest(
  o: ResolvedGithubOptions,
  token: string,
  method: string,
  url: string,
  what: string,
  json?: unknown,
): Promise<ApiResult> {
  // token を apiBase 以外へ送らない（Link の次の頁の URL もここを通る）
  if (!(url === o.apiBase || url.startsWith(`${o.apiBase}/`))) throw new RepoError("failed", `${what}: GitHub の API の外の URL は呼ばない`);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": GITHUB_USER_AGENT,
  };
  if (json !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await o.fetch(url, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  } catch {
    throw new RepoError("failed", `${what}: GitHub へ繋がらない`);
  }
  return { res, body: await readJson(res) };
}

/** Link header の rel="next" の URL。無ければ null。 */
export function nextLink(res: Response): string | null {
  const link = res.headers.get("link");
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m) return m[1]!;
  }
  return null;
}

/** 頁を辿る上限（止まらない応答への守り。100 件 × 100 頁）。 */
const MAX_PAGES = 100;

/** 頁を最後まで辿り、各頁の本文から items を取り出して繋げる。 */
export async function apiGetAll<T>(
  o: ResolvedGithubOptions,
  token: string,
  firstUrl: string,
  what: string,
  pick: (body: unknown) => T[] | null,
): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = firstUrl;
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) throw new RepoError("failed", `${what}: 頁が多すぎる`);
    const { res, body } = await apiRequest(o, token, "GET", url, what);
    if (!res.ok) throw apiError(res, body, what);
    const items = pick(body);
    if (!items) throw new RepoError("failed", `${what}: GitHub の応答の形が想定と違う`);
    out.push(...items);
    url = nextLink(res);
  }
  return out;
}
