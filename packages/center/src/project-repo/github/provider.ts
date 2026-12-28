// GitHub の RepoProvider（#225）。user access token だけで、一覧・新規作成・git の認証を行う。
// 1 接続 = 1 org の installation。token の取り方（更新を含む）と、接続から org を引く所は外から渡す（台帳は #226）。
import { RepoError, type GitAuth, type RemoteRepo, type RepoProvider } from "../contract.js";
import { createGithubGitAuth } from "./git-auth.js";
import { apiError, apiGetAll, apiRequest, resolveGithubOptions, type GithubAppOptions } from "./http.js";

/** 接続 1 件が指す先。 */
export interface GithubConnectionTarget {
  /** org の login。 */
  orgLogin: string;
  installationId: number;
}

export interface GithubProviderOptions extends GithubAppOptions {
  /** 使える access token を返す（createGithubTokenSource の getAccessToken）。 */
  getAccessToken(connectionId: string): Promise<string>;
  /**
   * GitHub が access token を 401 で断った時に、1 回だけ呼ぶ（createGithubTokenSource の refreshRejected）。
   * 返った token でもう 1 度だけ試す。無ければ 401 はそのまま needs_reauth。
   */
  refreshRejected?(connectionId: string, rejected: string): Promise<string>;
  /** 接続の id から org と installation を引く。無ければ undefined。 */
  getConnection(connectionId: string): GithubConnectionTarget | undefined;
}

interface RawRepo {
  name?: unknown;
  owner?: { login?: unknown } | null;
  private?: unknown;
  default_branch?: unknown;
}

function toRemoteRepo(raw: RawRepo | null): RemoteRepo | null {
  if (!raw || typeof raw !== "object") return null;
  const owner = raw.owner?.login;
  if (typeof raw.name !== "string" || typeof owner !== "string") return null;
  return {
    owner,
    name: raw.name,
    private: raw.private === true,
    defaultBranch: typeof raw.default_branch === "string" && raw.default_branch ? raw.default_branch : null,
  };
}

/** 422 の本文が「同じ名前が在る」を指すか（errors[] の field=name で、message が already exists）。 */
function isNameExists(body: unknown): boolean {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return false;
  return errors.some((e) => {
    const r = e as { field?: unknown; message?: unknown; code?: unknown } | null;
    if (!r || r.field !== "name") return false;
    return r.code === "already_exists" || (typeof r.message === "string" && /already exists/i.test(r.message));
  });
}

const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function createGithubProvider(options: GithubProviderOptions): RepoProvider {
  const o = resolveGithubOptions(options);

  const target = (connection: string): GithubConnectionTarget => {
    const t = options.getConnection(connection);
    if (!t) throw new RepoError("no_connection", "GitHub の接続が無い");
    return t;
  };
  /** 接続の org 以外の owner は扱わない（1 接続 = 1 org）。 */
  const checkOwner = (t: GithubConnectionTarget, owner: string): void => {
    if (!sameLogin(t.orgLogin, owner)) throw new RepoError("forbidden", `この接続は ${t.orgLogin} のもの。別の owner は扱えない`);
  };

  /** token を取って op を行う。GitHub が 401 で断ったら、1 回だけ更新して、もう 1 度だけ行う。 */
  const withToken = async <T>(connection: string, op: (token: string) => Promise<T>): Promise<T> => {
    const token = await options.getAccessToken(connection);
    try {
      return await op(token);
    } catch (e) {
      if (!options.refreshRejected || !(e instanceof RepoError) || e.code !== "needs_reauth") throw e;
      return op(await options.refreshRejected(connection, token));
    }
  };

  return {
    kind: "github",

    async listRepos(connection) {
      const t = target(connection);
      const raws = await withToken(connection, (token) =>
        apiGetAll<RawRepo | null>(
          o,
          token,
          `${o.apiBase}/user/installations/${t.installationId}/repositories?per_page=100`,
          "リポジトリの一覧",
          (body) => {
            const list = (body as { repositories?: unknown } | null)?.repositories;
            return Array.isArray(list) ? (list as (RawRepo | null)[]) : null;
          },
        ),
      );
      const out: RemoteRepo[] = [];
      for (const raw of raws) {
        const r = toRemoteRepo(raw);
        if (r) out.push(r);
      }
      return out;
    },

    async createRepo(connection, input) {
      const t = target(connection);
      checkOwner(t, input.owner);
      const what = "リポジトリの新規作成";
      return withToken(connection, async (token) => {
        const { res, body } = await apiRequest(o, token, "POST", `${o.apiBase}/orgs/${encodeURIComponent(t.orgLogin)}/repos`, what, {
          name: input.name,
          private: input.private,
        });
        if (res.status === 422 && isNameExists(body)) throw new RepoError("exists", `${t.orgLogin}/${input.name} は既に在る`);
        if (!res.ok) {
          throw apiError(res, body, what, "（org の設定で、member・app によるリポジトリの作成が禁じられている場合が在る）");
        }
        const repo = toRemoteRepo(body as RawRepo | null);
        if (!repo) throw new RepoError("failed", `${what}: GitHub の応答の形が想定と違う`);
        // 作った直後は空。GitHub は default_branch に既定の名前を返すが、契約は「空のリポジトリは null」
        return { ...repo, defaultBranch: null };
      });
    },

    async gitAuth(connection, repo): Promise<GitAuth> {
      const t = target(connection);
      checkOwner(t, repo.owner);
      const token = await options.getAccessToken(connection);
      return createGithubGitAuth({ webBase: o.webBase, owner: repo.owner, name: repo.name, token });
    },
  };
}
