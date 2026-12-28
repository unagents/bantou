/**
 * Gitea の接続（#226。docs/design/project-repository.md 4.1・15.2 の (i)）。
 * 利用者が入れた URL・ID・パスワードで、bantou 用の access token を API で直接作る（HTTP Basic。`POST /api/v1/users/{username}/tokens`）。
 * password・OTP は呼び出しの間だけ使い、保存・log・応答・error の文に出さない。token は台帳（connections.ts）にだけ置く。
 *
 * Gitea の応答は source の逐語（tag v1.22.6 と v28.5.0）で確かめた物。実機では確かめていない:
 * - 認証の失敗は 401 `{ message }`。v1.22.6 は理由の文がそのまま入る（`invalid provided OTP`・`Basic authorization is not allowed while webAuthn enrolled`・
 *   `user does not exist …`）。v28.5.0 は WebAuthn と OTP の試行の超過だけ理由が入り、他（password の違い・OTP の違い・SSO だけの account）は
 *   同じ `invalid username, password or token`（見分けられない）。
 * - password での API の認証を止めた設置（`ENABLE_BASIC_AUTHENTICATION=false`）は、Basic の header が無視され、未認証として 403（`reqSelfOrAdmin`）になる。
 * - token の口（作成・削除）は Basic の認証だけを受ける（`reqBasicOrRevProxyAuth`）。Basic の password の欄に token を入れた認証も Basic として通る
 *   （`AuthedMethod` が basic になる）ので、token の削除は password 無しで行える。
 * - scope の名前（`write:user` など）は 1.20 から。それより前は接続を断る。
 */
import { randomBytes } from "node:crypto";
import type { Logger } from "../log.js";
import { RepoError, type GitAuth, type RemoteRepo, type RepoConnectionInfo, type RepoProvider } from "./contract.js";
import type { RepoConnectionStore } from "./connections.js";

/** bantou 用の token に付ける scope（一覧・取得・送信・利用者と org への新規作成）。 */
export const GITEA_TOKEN_SCOPES: readonly string[] = ["write:user", "write:organization", "write:repository"];
/** token の名前の接頭辞（Gitea の設定の画面で、利用者が bantou の物と分かる）。 */
export const GITEA_TOKEN_PREFIX = "bantou-";
/** git の process にだけ渡す環境変数の名前（credential helper が読む）。 */
export const GIT_USERNAME_ENV = "BANTOU_GIT_USERNAME";
export const GIT_PASSWORD_ENV = "BANTOU_GIT_PASSWORD";

/** 利用者・org・リポジトリの名前（Gitea が許す文字）。URL に入れる前に検査する。 */
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const PAGE_LIMIT = 50;
const MAX_PAGES = 1000;

export interface GiteaConnectInput {
  baseUrl: string;
  username: string;
  password: string;
  /** TOTP の 2 要素認証を使う account の 6 桁のコード（`X-Gitea-OTP`）。 */
  otp?: string;
}

/** 切断の結果。remoteToken: deleted = Gitea の側の token も消した / remains = 消せず残った（tokenName の物） / none = 台帳に token が無かった。 */
export interface GiteaDisconnectResult {
  id: string;
  removed: boolean;
  remoteToken: "deleted" | "remains" | "none";
  tokenName?: string;
  message?: string;
}

/** 接続の結果。接続し直しで前の token を Gitea の側から消せなかった時は、その名前を remainingToken に入れる（接続自体は成功）。 */
export interface GiteaConnectResult {
  connection: RepoConnectionInfo;
  remainingToken?: string;
  message?: string;
}

export interface Gitea {
  provider: RepoProvider;
  connect(input: GiteaConnectInput): Promise<GiteaConnectResult>;
  disconnect(id: string): Promise<GiteaDisconnectResult>;
}

interface GiteaSecret {
  token: string;
  tokenId: number;
  tokenName: string;
  /** Gitea の利用者名（`/user` の login）。 */
  username: string;
}

interface Res {
  status: number;
  body: unknown;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const messageOf = (body: unknown): string => (isRec(body) && typeof body.message === "string" ? body.message : "");

/** Gitea の文から秘密の値を落とし、1 行・200 文字までにする。 */
function scrub(text: string, secrets: readonly (string | undefined)[]): string {
  let t = text;
  for (const s of secrets) if (s) t = t.split(s).join("[redacted]");
  return t.replace(/\s+/g, " ").trim().slice(0, 200);
}

/** 設置の URL を整える（http / https だけ。認証情報・query・fragment つきは断る。sub path は残す。末尾の / は落とす）。誤りの文に入力値を入れない。 */
export function normalizeGiteaBaseUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new RepoError("failed", "Gitea の URL の形でない（https://… の形で入れる）");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new RepoError("failed", "Gitea の URL は http か https だけ");
  if (u.username !== "" || u.password !== "") throw new RepoError("failed", "Gitea の URL に ID・パスワードを入れない");
  if (u.search !== "" || u.hash !== "") throw new RepoError("failed", "Gitea の URL に ? や # を入れない");
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

/** `1.22.6`・`28.5.0` から [major, minor]。読めなければ null。 */
function giteaVersionOf(v: string): [number, number] | null {
  const m = /^v?(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function checkName(kind: string, v: string): void {
  if (!NAME.test(v) || v === "." || v === "..") throw new RepoError("failed", `${kind}の名前の形でない（英数字と . _ - のみ）`);
}

export function createGitea(deps: { store: RepoConnectionStore; log?: Logger; fetch?: typeof fetch; timeoutMs?: number }): Gitea {
  const { store } = deps;
  const log = deps.log ?? (() => {});
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15_000;

  /** 1 回の HTTP。転送は辿らない（認証の header を別の所へ送らない）。届かない時は RepoError("failed")。 */
  async function http(method: string, url: string, headers: Record<string, string>, body?: string): Promise<Res & { location: string | null }> {
    let res: Response;
    try {
      res = await fetchImpl(url, { method, headers: { accept: "application/json", ...headers }, ...(body !== undefined ? { body } : {}), redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      const cause = (e as { cause?: { code?: unknown } } | null)?.cause?.code;
      throw new RepoError("failed", `Gitea に届かない（${new URL(url).host}）: ${typeof cause === "string" ? cause : e instanceof Error ? e.name : "error"}`);
    }
    let parsed: unknown;
    try {
      const text = await res.text();
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed, location: res.headers.get("location") };
  }

  const tokenHeader = (token: string): Record<string, string> => ({ authorization: `token ${token}` });
  const basicHeader = (user: string, pass: string): Record<string, string> => ({ authorization: `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}` });

  /** token での呼び出しの失敗を RepoError にする（401 は接続し直し）。 */
  function apiError(what: string, r: Res, secrets: readonly (string | undefined)[]): RepoError {
    const detail = scrub(messageOf(r.body), secrets);
    const tail = detail ? `（Gitea: ${detail}）` : "";
    if (r.status === 401) return new RepoError("needs_reauth", `${what}: Gitea が token を受け付けない。接続し直しが要る`);
    if (r.status === 403) return new RepoError("forbidden", `${what}: 権限が足りない${tail}`);
    if (r.status === 404) return new RepoError("not_found", `${what}: 見つからない${tail}`);
    if (r.status === 409) return new RepoError("exists", `${what}: 同じ名前が既に在る${tail}`);
    return new RepoError("failed", `${what}: Gitea が ${r.status} を返した${tail}`);
  }

  /** token で GET。200 以外は onFail を通して投げる。 */
  async function get(baseUrl: string, token: string, path: string, what: string, onFail: (r: Res) => RepoError): Promise<unknown> {
    const r = await http("GET", `${baseUrl}/api/v1${path}`, tokenHeader(token));
    if (r.status !== 200) throw onFail(r);
    if (r.body === undefined) throw new RepoError("failed", `${what}: Gitea の応答が読めない`);
    return r.body;
  }

  /** 頁を空になるまで読む（件数が limit より少ない事では止めない。server が limit を下げる事がある）。 */
  async function getAll(baseUrl: string, token: string, path: string, what: string, onFail: (r: Res) => RepoError): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await get(baseUrl, token, `${path}?page=${page}&limit=${PAGE_LIMIT}`, what, onFail);
      if (!Array.isArray(body)) throw new RepoError("failed", `${what}: Gitea の応答が一覧でない`);
      if (body.length === 0) return out;
      for (const x of body) if (isRec(x)) out.push(x);
    }
    throw new RepoError("failed", `${what}: 件数が多すぎる`);
  }

  const orgNameOf = (o: Record<string, unknown>): string | undefined => (typeof o.username === "string" && o.username ? o.username : typeof o.name === "string" && o.name ? o.name : undefined);

  function toRemote(r: Record<string, unknown>): RemoteRepo | undefined {
    const o = isRec(r.owner) ? r.owner : {};
    const owner = typeof o.login === "string" && o.login ? o.login : typeof o.username === "string" ? o.username : "";
    if (!owner || typeof r.name !== "string" || !r.name) return undefined;
    // 空のリポジトリは default_branch に設定の既定の名前が入るので、empty の印で見分ける
    const branch = r.empty === true || typeof r.default_branch !== "string" || r.default_branch === "" ? null : r.default_branch;
    return { owner, name: r.name, private: r.private === true, defaultBranch: branch };
  }

  /** token を Gitea の側から消す（Basic の password の欄に token。password は要らない）。消えた・元から無い = true。投げない。 */
  async function deleteToken(baseUrl: string, username: string, token: string, tokenId: number): Promise<boolean> {
    try {
      const r = await http("DELETE", `${baseUrl}/api/v1/users/${encodeURIComponent(username)}/tokens/${tokenId}`, basicHeader(username, token));
      return r.status === 204 || r.status === 404;
    } catch {
      return false;
    }
  }

  /** 設置が Gitea で、版が足りるかを確かめる（認証なし）。 */
  async function probe(baseUrl: string): Promise<void> {
    const r = await http("GET", `${baseUrl}/api/v1/version`, {});
    if (r.status >= 300 && r.status < 400) throw new RepoError("failed", "Gitea の URL が別の場所へ転送される。転送先の URL（https かどうか・末尾の path）を入れ直す");
    // ログインしないと何も見せない設置（REQUIRE_SIGNIN_VIEW）は版を見せない。token の作成へ進む
    if (r.status === 401 || r.status === 403) return;
    const version = isRec(r.body) && typeof r.body.version === "string" ? r.body.version : undefined;
    if (r.status !== 200 || version === undefined) throw new RepoError("failed", "この URL は Gitea ではない（/api/v1/version が Gitea の応答を返さない）");
    const v = giteaVersionOf(version);
    if (v && (v[0] < 1 || (v[0] === 1 && v[1] < 20))) throw new RepoError("failed", `この Gitea は古い（${scrub(version, [])}）。1.20 以上が要る`);
  }

  /** token の作成の失敗を、画面に出せる理由にする（秘密の値を入れない）。 */
  function tokenCreateError(r: Res, hasOtp: boolean, secrets: readonly (string | undefined)[]): RepoError {
    const msg = messageOf(r.body);
    if (r.status === 401) {
      if (/webauthn/i.test(msg)) return new RepoError("forbidden", "この account は security key・passkey を登録していて、ID・パスワードでは接続できない");
      if (/too many failed OTP/i.test(msg)) return new RepoError("forbidden", "2 要素認証のコードの失敗が続いた。時間を置いてやり直す");
      if (/OTP/i.test(msg)) return new RepoError("forbidden", hasOtp ? "2 要素認証のコードが違う（使い終わったコードは使えない。新しいコードを入れる）" : "この account は 2 要素認証（TOTP）を使っている。6 桁のコードも入れる");
      if (/auth required/i.test(msg)) return new RepoError("forbidden", "この Gitea は ID・パスワードでの API の認証を受け付けない（設置の設定）");
      return new RepoError(
        "forbidden",
        hasOtp
          ? "ID・パスワード・2 要素認証のコードのどれかが違う（コードは 1 回しか使えない）。外部ログイン（SSO）だけの account は password が無いので接続できない"
          : "ID かパスワードが違う。2 要素認証（TOTP）を使う account は 6 桁のコードも要る。外部ログイン（SSO）だけの account は password が無いので接続できない",
      );
    }
    if (r.status === 403) {
      if (/not activated/i.test(msg)) return new RepoError("forbidden", "この account は有効になっていない（Gitea の側で有効にする）");
      return new RepoError("forbidden", "Gitea が ID・パスワードでの認証を受け付けなかった（設置が password での API の認証を止めている時にこうなる）");
    }
    if (r.status === 404) return new RepoError("failed", "Gitea にその利用者が居ない（ID は利用者名で入れる。メールアドレスではない）");
    if (r.status >= 300 && r.status < 400) return new RepoError("failed", "Gitea の URL が別の場所へ転送される。転送先の URL を入れ直す");
    const detail = scrub(msg, secrets);
    return new RepoError("failed", `token を作れない: Gitea が ${r.status} を返した${detail ? `（Gitea: ${detail}）` : ""}`);
  }

  /** 接続と秘密の値を引く（無い = no_connection、接続し直しが要る状態 = needs_reauth）。 */
  function use(id: string): { info: RepoConnectionInfo; secret: GiteaSecret } {
    const info = store.get(id);
    const s = store.secretOf(id);
    if (!info || info.kind !== "gitea" || !s || typeof s.token !== "string" || typeof s.username !== "string") throw new RepoError("no_connection", "Gitea の接続が無い");
    if (info.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る${info.reason ? `（${info.reason}）` : ""}`);
    return { info, secret: { token: s.token, username: s.username, tokenId: typeof s.tokenId === "number" ? s.tokenId : 0, tokenName: typeof s.tokenName === "string" ? s.tokenName : "" } };
  }

  /** 401 は接続し直しの状態にして保存してから投げる。 */
  const failFor = (id: string, what: string, token: string) => (r: Res): RepoError => {
    if (r.status === 401) {
      try { store.markNeedsReauth(id, "Gitea が token を受け付けない（消された・無効になった）"); } catch (e) { log(`接続 ${id} の状態を保存できない: ${e instanceof Error ? e.message : String(e)}`); }
    }
    return apiError(what, r, [token]);
  };

  /** 利用者の名前と、リポジトリを作れる owner（利用者と、作れる org）。 */
  async function identity(baseUrl: string, token: string, onFail: (what: string) => (r: Res) => RepoError): Promise<{ login: string; owners: string[] }> {
    const me = await get(baseUrl, token, "/user", "利用者の確認", onFail("利用者の確認"));
    const login = isRec(me) && typeof me.login === "string" ? me.login : "";
    if (!NAME.test(login)) throw new RepoError("failed", "利用者の確認: Gitea の応答が読めない");
    const owners = [login];
    for (const o of await getAll(baseUrl, token, "/user/orgs", "org の一覧", onFail("org の一覧"))) {
      const org = orgNameOf(o);
      if (!org || !NAME.test(org)) continue;
      const p = await get(baseUrl, token, `/users/${encodeURIComponent(login)}/orgs/${encodeURIComponent(org)}/permissions`, "org の権限の確認", onFail("org の権限の確認"));
      if (isRec(p) && p.can_create_repository === true) owners.push(org);
    }
    return { login, owners };
  }

  const provider: RepoProvider = {
    kind: "gitea",
    async listRepos(connection) {
      const { info, secret } = use(connection);
      const onFail = (what: string) => failFor(connection, what, secret.token);
      const rows = await getAll(info.baseUrl, secret.token, "/user/repos", "リポジトリの一覧", onFail("リポジトリの一覧"));
      // /user/repos は利用者が owner の物だけ。org の物は org ごとに読む
      for (const o of await getAll(info.baseUrl, secret.token, "/user/orgs", "org の一覧", onFail("org の一覧"))) {
        const org = orgNameOf(o);
        if (!org || !NAME.test(org)) continue;
        rows.push(...(await getAll(info.baseUrl, secret.token, `/orgs/${encodeURIComponent(org)}/repos`, "org のリポジトリの一覧", onFail("org のリポジトリの一覧"))));
      }
      const seen = new Set<string>();
      const out: RemoteRepo[] = [];
      for (const r of rows) {
        const repo = toRemote(r);
        if (!repo) continue;
        const key = `${repo.owner}/${repo.name}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(repo);
      }
      return out;
    },
    async createRepo(connection, input) {
      const { info, secret } = use(connection);
      checkName("owner ", input.owner);
      checkName("リポジトリ", input.name);
      const mine = input.owner.toLowerCase() === secret.username.toLowerCase();
      const path = mine ? "/user/repos" : `/orgs/${encodeURIComponent(input.owner)}/repos`;
      const r = await http("POST", `${info.baseUrl}/api/v1${path}`, { ...tokenHeader(secret.token), "content-type": "application/json" }, JSON.stringify({ name: input.name, private: input.private, auto_init: false }));
      if (r.status !== 201) throw failFor(connection, "リポジトリの作成", secret.token)(r);
      const repo = isRec(r.body) ? toRemote(r.body) : undefined;
      if (!repo) throw new RepoError("failed", "リポジトリの作成: 作れたが Gitea の応答が読めない");
      return repo;
    },
    async gitAuth(connection, repo): Promise<GitAuth> {
      const { info, secret } = use(connection);
      checkName("owner ", repo.owner);
      checkName("リポジトリ", repo.name);
      // 認証は URL にも git の設定にも書かない。この git の process の環境変数だけ:
      // 1 つ目の空の credential.helper で、利用者の設定の helper（OS の keychain など）をこの process では使わせない（token を保存させない）
      // 2 つ目は Gitea の host にだけ効く helper。値は環境変数から読む（別の host への要求には答えない）
      const helper = `!f() { test "$1" = get && printf 'username=%s\\npassword=%s\\n' "$${GIT_USERNAME_ENV}" "$${GIT_PASSWORD_ENV}"; }; f`;
      return {
        url: `${info.baseUrl}/${repo.owner}/${repo.name}.git`,
        env: {
          GIT_TERMINAL_PROMPT: "0",
          GIT_ASKPASS: "",
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "credential.helper",
          GIT_CONFIG_VALUE_0: "",
          GIT_CONFIG_KEY_1: `credential.${new URL(info.baseUrl).origin}.helper`,
          GIT_CONFIG_VALUE_1: helper,
          [GIT_USERNAME_ENV]: secret.username,
          [GIT_PASSWORD_ENV]: secret.token,
        },
        // 一時 file は作らない（消す物が無い）
        dispose: async () => {},
      };
    },
  };
  store.register(provider);

  return {
    provider,
    async connect(input) {
      const baseUrl = normalizeGiteaBaseUrl(input.baseUrl);
      const username = input.username.trim();
      const password = input.password;
      const otp = input.otp?.trim() || undefined;
      if (!NAME.test(username)) throw new RepoError("failed", "ID は Gitea の利用者名で入れる（メールアドレスではない）");
      if (password === "") throw new RepoError("failed", "パスワードが空");
      await probe(baseUrl);

      const tokenName = `${GITEA_TOKEN_PREFIX}${randomBytes(6).toString("hex")}`;
      const created = await http(
        "POST",
        `${baseUrl}/api/v1/users/${encodeURIComponent(username)}/tokens`,
        { ...basicHeader(username, password), "content-type": "application/json", ...(otp ? { "x-gitea-otp": otp } : {}) },
        JSON.stringify({ name: tokenName, scopes: GITEA_TOKEN_SCOPES }),
      );
      if (created.status !== 201) throw tokenCreateError(created, otp !== undefined, [password, otp]);
      const token = isRec(created.body) && typeof created.body.sha1 === "string" ? created.body.sha1 : "";
      const tokenId = isRec(created.body) && typeof created.body.id === "number" ? created.body.id : 0;
      if (token === "" || tokenId === 0) throw new RepoError("failed", `token を作れたが Gitea の応答が読めない（Gitea の側に token「${tokenName}」が残っていれば消す）`);

      let saved = false;
      try {
        // ここから先は token だけを使う（password・OTP はもう送らない。OTP は 1 回しか使えない）
        const { login, owners } = await identity(baseUrl, token, (what) => (r) => (r.status === 401 ? new RepoError("failed", `${what}: 作った token を Gitea が受け付けない`) : apiError(what, r, [password, otp, token])));
        // 同じ設置・同じ利用者の接続が在れば、id を保って token を差し替える（プロジェクトの参照を切らない）
        const old = store.list().find((c) => c.kind === "gitea" && c.baseUrl === baseUrl && String(store.secretOf(c.id)?.username ?? "").toLowerCase() === login.toLowerCase());
        const oldSecret = old ? store.secretOf(old.id) : undefined;
        const info: RepoConnectionInfo = { id: old?.id ?? `gitea-${randomBytes(6).toString("hex")}`, kind: "gitea", label: `${login}@${new URL(baseUrl).host}`, baseUrl, owners, state: "ok" };
        store.put(info, { token, tokenId, tokenName, username: login } satisfies GiteaSecret);
        saved = true;
        if (oldSecret && typeof oldSecret.tokenId === "number" && oldSecret.tokenId !== tokenId) {
          // 前の token を消す（Basic の password の欄に新しい token。password・OTP は送り直さない）。消せなくても接続し直しは成功
          if (!(await deleteToken(baseUrl, login, token, oldSecret.tokenId))) {
            const remainingToken = typeof oldSecret.tokenName === "string" ? oldSecret.tokenName : "";
            log(`Gitea の接続 ${info.id}: 前の token（${remainingToken}）を Gitea の側から消せなかった`);
            return { connection: info, remainingToken, message: `Gitea の側の前の token「${remainingToken}」は消せなかった。Gitea の設定（アプリケーション）の画面で消せる` };
          }
        }
        return { connection: info };
      } catch (e) {
        // 保存まで行けなかった token を Gitea の側に残さない
        if (!saved && !(await deleteToken(baseUrl, username, token, tokenId))) log(`Gitea の接続に失敗: 作りかけの token（${tokenName}）を Gitea の側から消せなかった`);
        throw e;
      }
    },
    async disconnect(id) {
      const info = store.get(id);
      const s = store.secretOf(id);
      if (!info || info.kind !== "gitea") throw new RepoError("no_connection", "Gitea の接続が無い");
      let result: GiteaDisconnectResult = { id, removed: true, remoteToken: "none" };
      if (s && typeof s.token === "string" && typeof s.username === "string" && typeof s.tokenId === "number") {
        const tokenName = typeof s.tokenName === "string" ? s.tokenName : "";
        result = (await deleteToken(info.baseUrl, s.username, s.token, s.tokenId))
          ? { id, removed: true, remoteToken: "deleted", tokenName }
          : { id, removed: true, remoteToken: "remains", tokenName, message: `Gitea の側の token「${tokenName}」は消せなかった。Gitea の設定（アプリケーション）の画面で消せる` };
      }
      await store.remove(id);
      return result;
    },
  };
}
