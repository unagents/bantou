// GitHub App の installation の見つけ方（#225）。外から届く戻り先（callback）は使わない:
// 利用者に install の URL を開いてもらい、その後 `GET /user/installations` を見る（設計 15.1）。
import { RepoError } from "../contract.js";
import { apiGetAll, resolveGithubOptions, type GithubAppOptions } from "./http.js";

/** 利用者に開いてもらう install の URL。 */
export function githubInstallUrl(options: GithubAppOptions): string {
  const o = resolveGithubOptions(options);
  if (!o.appSlug) throw new RepoError("failed", "GitHub App の slug が設定されていない");
  return `${o.webBase}/apps/${encodeURIComponent(o.appSlug)}/installations/new`;
}

/** installation 1 件と、接続として受けられるか。 */
export interface GithubInstallationCandidate {
  installationId: number;
  /** account（org・利用者）の login。 */
  login: string;
  /** `Organization`・`User` 等（GitHub の account.type）。 */
  accountType: string;
  /** `all`・`selected`。 */
  repositorySelection: string;
  /** 接続として受けられるか（org で、全リポジトリが対象で、止められていない）。 */
  acceptable: boolean;
  /** 受けられない理由。 */
  reason?: string;
}

interface RawInstallation {
  id?: unknown;
  account?: { login?: unknown; type?: unknown } | null;
  repository_selection?: unknown;
  suspended_at?: unknown;
}

function toCandidate(raw: RawInstallation | null): GithubInstallationCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  const login = raw.account?.login;
  if (typeof raw.id !== "number" || typeof login !== "string") return null;
  const accountType = typeof raw.account?.type === "string" ? raw.account.type : "";
  const repositorySelection = typeof raw.repository_selection === "string" ? raw.repository_selection : "";
  let reason: string | undefined;
  if (accountType !== "Organization") {
    reason = `${login} は organization ではない（個人の account は扱わない）`;
  } else if (repositorySelection !== "all") {
    reason = `${login} への install が「選んだリポジトリだけ」になっている。GitHub の install の設定で「All repositories」に変えてから追加する`;
  } else if (raw.suspended_at != null) {
    reason = `${login} への install が止められている（suspended）`;
  }
  return { installationId: raw.id, login, accountType, repositorySelection, acceptable: reason === undefined, ...(reason === undefined ? {} : { reason }) };
}

/** user access token で見える、この app の installation の一覧（受けられない物も理由つきで返す）。 */
export async function listGithubInstallations(options: GithubAppOptions, accessToken: string): Promise<GithubInstallationCandidate[]> {
  const o = resolveGithubOptions(options);
  const raws = await apiGetAll<RawInstallation | null>(o, accessToken, `${o.apiBase}/user/installations?per_page=100`, "installation の一覧", (body) => {
    const list = (body as { installations?: unknown } | null)?.installations;
    return Array.isArray(list) ? (list as (RawInstallation | null)[]) : null;
  });
  const out: GithubInstallationCandidate[] = [];
  for (const raw of raws) {
    const c = toCandidate(raw);
    if (c) out.push(c);
  }
  return out;
}

/** 受けられない installation を理由つきで断る（設計 16 節 D3・D4）。 */
export function assertAcceptableInstallation(c: GithubInstallationCandidate): void {
  if (!c.acceptable) throw new RepoError("forbidden", c.reason ?? "この installation は接続として受けられない");
}
