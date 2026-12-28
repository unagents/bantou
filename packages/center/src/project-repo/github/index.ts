// GitHub の接続（#225）の入口。台帳への繋ぎ込みと接続の流れは connect.ts（createGithub）。service.ts がそれを GraphQL へ出す。
// connect.ts は token を account（承認した GitHub の利用者）ごとに置くので、tokens.ts の `connectionId` には account の id を渡している。
export { GITHUB_API_BASE, GITHUB_WEB_BASE, type FetchLike, type GithubAppOptions } from "./http.js";
export {
  createGithubDeviceFlow,
  type GithubDeviceFlow,
  type GithubDeviceFlowInfo,
  type GithubDeviceFlowSession,
  type GithubDevicePollResult,
} from "./device-flow.js";
export {
  createGithubTokenSource,
  DEFAULT_REFRESH_MARGIN_MS,
  refreshGithubTokens,
  type GithubTokens,
  type GithubTokenSource,
  type GithubTokenSourceOptions,
  type GithubTokenStore,
} from "./tokens.js";
export { assertAcceptableInstallation, githubInstallUrl, listGithubInstallations, type GithubInstallationCandidate } from "./installations.js";
export { createGithubProvider, type GithubConnectionTarget, type GithubProviderOptions } from "./provider.js";
export { createGithubGitAuth, GITHUB_GIT_TOKEN_ENV, GITHUB_GIT_USERNAME } from "./git-auth.js";
export {
  createGithub,
  GITHUB_AUTHORIZED_TTL_MS,
  GITHUB_FINISHED_TTL_MS,
  GITHUB_MAX_FLOWS,
  type Github,
  type GithubAppConfig,
  type GithubConnectFlowView,
  type GithubConnectState,
  type GithubDeps,
  type GithubDisconnectResult,
  type GithubInstallationView,
} from "./connect.js";
