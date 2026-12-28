// GitHub App の user access token の更新（#225）。client id だけで更新する（client secret・秘密鍵は持たない。設計 15.1）。
// refresh token は使うたびに切り替わる（前の物は使えなくなる）ので、
//   - 接続ごとに更新を 1 本にまとめる（同時に呼ばれても GitHub へは 1 回）
//   - 新しい組は、使う前に保存する（saveTokens が済んでから返す）
//   - 応答を受け取れなかった時（通信の失敗・5xx・JSON でない）は、やり直せる失敗（failed）にする。同じ refresh token でやり直しても害は無い:
//     GitHub の側で切り替わっていれば次の更新がはっきり断られ（その時に「接続し直し」）、切り替わっていなければ次で通る
//   - 「接続し直し」（needs_reauth）にするのは、GitHub がはっきり断った時だけ
import { RepoError } from "../contract.js";
import { GITHUB_USER_AGENT, readJson, resolveGithubOptions, type GithubAppOptions, type ResolvedGithubOptions } from "./http.js";

/** token の組（center の側の秘密の値。応答・log・Error の message・repo/ に出さない）。時刻は ms。 */
export interface GithubTokens {
  accessToken: string;
  /** null = 期限なし（app の設定で token の期限を切っている時）。 */
  accessTokenExpiresAt: number | null;
  /** null = 更新できない（期限なしの token）。 */
  refreshToken: string | null;
  refreshTokenExpiresAt: number | null;
}

/** OAuth の口（`/login/oauth/access_token`・`/login/device/code`）の応答。error の時も HTTP は 200 で来るので、本文で見分ける。 */
export type OauthReply =
  | { kind: "ok"; body: Record<string, unknown> }
  /** GitHub がはっきり断った（本文に error が在る）。code は英小文字と `_` だけに絞った物。 */
  | { kind: "error"; code: string; body: Record<string, unknown> }
  /** 応答を受け取れなかった・読めなかった（通信の失敗・5xx・JSON でない）。 */
  | { kind: "lost" };

/** OAuth の口を 1 回呼ぶ。投げない（通信の失敗は kind: "lost"）。 */
export async function oauthPost(o: ResolvedGithubOptions, path: string, params: Record<string, string>): Promise<OauthReply> {
  let res: Response;
  try {
    res = await o.fetch(`${o.webBase}${path}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": GITHUB_USER_AGENT },
      body: new URLSearchParams(params).toString(),
    });
  } catch {
    return { kind: "lost" };
  }
  const body = await readJson(res);
  if (!body || typeof body !== "object" || Array.isArray(body)) return { kind: "lost" };
  const rec = body as Record<string, unknown>;
  if (typeof rec.error === "string") return { kind: "error", code: /^[a-z_]{1,64}$/.test(rec.error) ? rec.error : "unknown", body: rec };
  if (!res.ok) return { kind: "lost" };
  return { kind: "ok", body: rec };
}

const seconds = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** token の応答を GithubTokens にする。access_token が無ければ null。 */
export function parseTokens(body: Record<string, unknown>, now: number): GithubTokens | null {
  if (typeof body.access_token !== "string" || !body.access_token) return null;
  const exp = seconds(body.expires_in);
  const rexp = seconds(body.refresh_token_expires_in);
  const refresh = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null;
  return {
    accessToken: body.access_token,
    accessTokenExpiresAt: exp === null ? null : now + exp * 1000,
    refreshToken: refresh,
    refreshTokenExpiresAt: refresh === null || rexp === null ? null : now + rexp * 1000,
  };
}

const LOST_MESSAGE = "token の更新の応答を受け取れなかった（やり直せる）";
const DEAD_REASON = "refresh token が無効・期限切れ。接続し直しが要る";
const CONFIG_ERRORS = new Set(["incorrect_client_credentials", "unsupported_grant_type"]);

/**
 * refresh token で新しい組を取る（1 回だけ呼ぶ。やり直さない）。
 *   GitHub がはっきり断った → RepoError("needs_reauth")
 *   応答を受け取れなかった・読めなかった、設定の誤りと判る断り（client id の誤り等）→ RepoError("failed")
 */
export async function refreshGithubTokens(options: GithubAppOptions, refreshToken: string): Promise<GithubTokens> {
  const o = resolveGithubOptions(options);
  const reply = await oauthPost(o, "/login/oauth/access_token", {
    client_id: o.clientId,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  if (reply.kind === "lost") throw new RepoError("failed", LOST_MESSAGE);
  if (reply.kind === "error") {
    // 設定の誤り（refresh token の良し悪しと関係ない断り）だけ failed。他の断りは refresh token が使えない扱い
    // （無効な refresh token の error の名前は GitHub の docs に書かれていないので、名前で絞らない）。
    if (CONFIG_ERRORS.has(reply.code)) throw new RepoError("failed", `token の更新を GitHub が断った（${reply.code}）`);
    throw new RepoError("needs_reauth", DEAD_REASON);
  }
  const tokens = parseTokens(reply.body, o.now());
  if (!tokens) throw new RepoError("failed", LOST_MESSAGE);
  return tokens;
}

/** token の置き場（#226 の接続の台帳が実装する）。 */
export interface GithubTokenStore {
  /** 接続の今の組。接続が無ければ undefined。 */
  loadTokens(connectionId: string): GithubTokens | undefined | Promise<GithubTokens | undefined>;
  /** 新しい組を保存する。済むまで新しい token は使わない。投げたら保存できていない扱い。 */
  saveTokens(connectionId: string, tokens: GithubTokens): void | Promise<void>;
  /** 接続し直しが要ると判った時（GitHub が refresh token をはっきり断った等）に呼ぶ（台帳が state を needs-reauth にする）。reason に秘密の値は無い。 */
  onNeedsReauth?(connectionId: string, reason: string): void | Promise<void>;
}

export interface GithubTokenSourceOptions extends GithubAppOptions {
  store: GithubTokenStore;
  /** access token の残りがこれ未満なら、使う前に更新する。既定 5 分。 */
  refreshMarginMs?: number;
}

export interface GithubTokenSource {
  /**
   * 使える access token。残りが少なければ先に更新する。接続が無い → no_connection、GitHub が更新を断った → needs_reauth。
   * 更新がやり直せる失敗で終わった時、今の access token がまだ期限内ならそれを返す。期限を過ぎていれば failed。
   */
  getAccessToken(connectionId: string): Promise<string>;
  /**
   * GitHub の API が rejected（渡した access token）を 401 で断った時に、1 回だけ更新を試す。
   * 置き場の組が既に別の物なら、それを返す（更新しない）。GitHub が更新を断った → needs_reauth。
   */
  refreshRejected(connectionId: string, rejected: string): Promise<string>;
}

export const DEFAULT_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function createGithubTokenSource(options: GithubTokenSourceOptions): GithubTokenSource {
  const o = resolveGithubOptions(options);
  const { store } = options;
  const margin = options.refreshMarginMs ?? DEFAULT_REFRESH_MARGIN_MS;
  /** 接続ごとの進行中の 1 本。key が同じ呼び出しは結果を分け合い、違う呼び出しは終わるのを待ってから走る。 */
  const inflight = new Map<string, { key: string; p: Promise<string> }>();
  /** GitHub がはっきり断った refresh token。置き場の組が替わる（接続し直す）まで、同じ物で GitHub を呼ばない。 */
  const dead = new Map<string, string>();
  /** GitHub からは取れたが、保存に失敗した組。次の呼び出しで保存からやり直す（もう 1 度更新はしない）。 */
  const unsaved = new Map<string, GithubTokens>();

  const fresh = (t: GithubTokens): boolean => t.accessTokenExpiresAt === null || t.accessTokenExpiresAt - o.now() >= margin;

  const needsReauth = async (id: string, refreshToken: string | null, reason: string): Promise<never> => {
    if (refreshToken !== null) dead.set(id, refreshToken);
    o.log(`github: 接続し直しが要る connection=${id}: ${reason}`);
    try {
      await store.onNeedsReauth?.(id, reason);
    } catch {
      o.log(`github: 接続し直しの記録に失敗 connection=${id}`);
    }
    throw new RepoError("needs_reauth", reason);
  };

  const save = async (id: string, tokens: GithubTokens): Promise<void> => {
    try {
      await store.saveTokens(id, tokens);
    } catch {
      unsaved.set(id, tokens);
      o.log(`github: 新しい token の保存に失敗 connection=${id}`);
      throw new RepoError("failed", "新しい token を保存できなかった（保存できるまで使わない）");
    }
    unsaved.delete(id);
  };

  const run = async (id: string, rejected?: string): Promise<string> => {
    let tokens: GithubTokens | undefined = unsaved.get(id);
    if (tokens) {
      await save(id, tokens);
    } else {
      tokens = await store.loadTokens(id);
      if (!tokens) throw new RepoError("no_connection", "GitHub の接続が無い");
    }
    if (tokens.refreshToken !== null && dead.get(id) === tokens.refreshToken) throw new RepoError("needs_reauth", DEAD_REASON);
    dead.delete(id);
    if (rejected === undefined ? fresh(tokens) : tokens.accessToken !== rejected) return tokens.accessToken;
    const refreshToken = tokens.refreshToken;
    if (refreshToken === null) {
      return needsReauth(id, null, `access token ${rejected === undefined ? "の期限が切れていて" : "が断られ"}、更新の手段が無い。接続し直しが要る`);
    }
    if (tokens.refreshTokenExpiresAt !== null && tokens.refreshTokenExpiresAt <= o.now()) return needsReauth(id, refreshToken, DEAD_REASON);
    let next: GithubTokens;
    try {
      next = await refreshGithubTokens(options, refreshToken);
    } catch (e) {
      if (e instanceof RepoError && e.code === "needs_reauth") return needsReauth(id, refreshToken, e.message);
      // やり直せる失敗: 期限前の更新なら、まだ期限内の access token をそのまま渡す
      if (rejected === undefined && (tokens.accessTokenExpiresAt === null || tokens.accessTokenExpiresAt > o.now())) {
        o.log(`github: token の更新に失敗（期限内の token を使い続ける）connection=${id}`);
        return tokens.accessToken;
      }
      throw e;
    }
    await save(id, next);
    o.log(`github: token を更新した connection=${id}`);
    return next.accessToken;
  };

  const start = (id: string, key: string, fn: () => Promise<string>): Promise<string> => {
    const cur = inflight.get(id);
    if (cur) {
      if (cur.key === key) return cur.p;
      const again = (): Promise<string> => start(id, key, fn);
      return cur.p.then(again, again);
    }
    const p = fn().finally(() => inflight.delete(id));
    inflight.set(id, { key, p });
    return p;
  };

  return {
    getAccessToken: (connectionId) => start(connectionId, "get", () => run(connectionId)),
    refreshRejected: (connectionId, rejected) => start(connectionId, `rejected:${rejected}`, () => run(connectionId, rejected)),
  };
}
