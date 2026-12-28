// The calls for the project's repository and the connections to GitHub / Gitea (the documents and texts are in `repo-util.ts`).
import { graphql, targetKey } from "./graphql";
import { isSchemaRejection } from "./session-changes-util";
import {
  M_ADD_GITHUB_INSTALLATIONS,
  M_CANCEL_GITHUB_CONNECT,
  M_COMPLETE_GITHUB_CONNECT,
  M_CONNECT_GITEA,
  M_DISCONNECT_REPO_CONNECTION,
  M_PUBLISH_SESSION_REPOSITORY,
  M_START_GITHUB_CONNECT,
  Q_GITHUB_CONNECT_STATUS,
  Q_GITHUB_INSTALLATIONS,
  Q_GITHUB_INSTALLATIONS_PLAIN,
  Q_REPO_CONNECTION_REPOS,
  Q_REPO_CONNECTIONS,
  Q_SESSION_MIGRATIONS,
  Q_SESSION_REPOSITORY,
  repoSupport,
  secretSafeErrorText,
  type GiteaConnectResult,
  type GithubConnectFlow,
  type GithubInstallations,
  type ProjectRepository,
  type RemoteRepo,
  type RepoConnection,
  type RepoDisconnectResult,
  type RepositoryMigration,
} from "./repo-util";

/**
 * The center's connections. `null`: the center has none of this (an older one): remembered, so it is not asked again until the
 * sessions' stream reopens. Any other failure is thrown.
 */
export async function repoConnectionList(): Promise<RepoConnection[] | null> {
  const key = await targetKey();
  if (repoSupport.get(key) === false) return null;
  try {
    const r = await graphql.request<{ repoConnections: RepoConnection[] }>(Q_REPO_CONNECTIONS);
    repoSupport.set(key, true);
    return r.repoConnections;
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    repoSupport.set(key, false);
    return null;
  }
}

/** Whether the center has the repository connections (false also when it could not be asked: nothing new is shown then). */
export const repoSupported = async (): Promise<boolean> => repoConnectionList().then((l) => l !== null, () => false);

export const repoConnectionRepos = async (connection: string): Promise<RemoteRepo[]> =>
  (await graphql.request<{ repoConnectionRepos: RemoteRepo[] }>(Q_REPO_CONNECTION_REPOS, { connection })).repoConnectionRepos;

/**
 * Connect a Gitea. The password and the code are sent once and kept nowhere. A failure is thrown as a plain `Error` whose text is
 * built again (the original error does not travel on: it must not carry a value).
 */
export async function giteaConnect(input: { baseUrl: string; username: string; password: string; otp?: string }): Promise<GiteaConnectResult> {
  const otp = input.otp?.trim() || null;
  try {
    return (await graphql.request<{ connectGitea: GiteaConnectResult }>(M_CONNECT_GITEA, { baseUrl: input.baseUrl.trim(), username: input.username.trim(), password: input.password, otp })).connectGitea;
  } catch (e) {
    throw new Error(isSchemaRejection(e) ? "この center は Gitea の接続に対応していない" : secretSafeErrorText(e, [input.password, otp ?? ""]));
  }
}

export const repoConnectionDisconnect = async (id: string): Promise<RepoDisconnectResult> =>
  (await graphql.request<{ disconnectRepoConnection: RepoDisconnectResult }>(M_DISCONNECT_REPO_CONNECTION, { id })).disconnectRepoConnection;

export const githubConnectStart = async (): Promise<GithubConnectFlow> =>
  (await graphql.request<{ startGithubConnect: GithubConnectFlow }>(M_START_GITHUB_CONNECT)).startGithubConnect;
export const githubConnectStatus = async (flowId: string): Promise<GithubConnectFlow> =>
  (await graphql.request<{ githubConnectStatus: GithubConnectFlow }>(Q_GITHUB_CONNECT_STATUS, { flowId })).githubConnectStatus;
export const githubConnectComplete = async (flowId: string, installationIds: string[]): Promise<RepoConnection[]> =>
  (await graphql.request<{ completeGithubConnect: RepoConnection[] }>(M_COMPLETE_GITHUB_CONNECT, { flowId, installationIds })).completeGithubConnect;
export const githubConnectCancel = async (flowId: string): Promise<boolean> =>
  (await graphql.request<{ cancelGithubConnect: boolean }>(M_CANCEL_GITHUB_CONNECT, { flowId })).cancelGithubConnect;
/** The orgs of a connection's user. A center whose answer has no `installUrl` is asked again without it (the URL is then not shown). */
export async function githubInstallationList(connection: string): Promise<GithubInstallations> {
  try {
    return (await graphql.request<{ githubInstallations: GithubInstallations }>(Q_GITHUB_INSTALLATIONS, { connection })).githubInstallations;
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    const r = (await graphql.request<{ githubInstallations: Omit<GithubInstallations, "installUrl"> }>(Q_GITHUB_INSTALLATIONS_PLAIN, { connection })).githubInstallations;
    return { ...r, installUrl: null };
  }
}
export const githubInstallationsAdd = async (connection: string, installationIds: string[]): Promise<RepoConnection[]> =>
  (await graphql.request<{ addGithubInstallations: RepoConnection[] }>(M_ADD_GITHUB_INSTALLATIONS, { connection, installationIds })).addGithubInstallations;

/** A session's repository. `null`: it has none (a session before this), or the center does not tell (an older one; not asked again). */
export async function sessionRepository(name: string): Promise<ProjectRepository | null> {
  const key = await targetKey();
  if (repoSupport.get(key) === false) return null;
  try {
    return (await graphql.request<{ session: { repository: ProjectRepository | null } | null }>(Q_SESSION_REPOSITORY, { name })).session?.repository ?? null;
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    repoSupport.set(key, false);
    return null;
  }
}

/**
 * 付け替え: the session's local git goes to a new repository at the connection (all branches and tags), and the session's repository
 * becomes that one. It can take long (a push); nothing here gives up on it. A refusal is thrown as the center said it (`repoCode`).
 */
export async function sessionRepositoryPublish(input: { name: string; connection: string; owner: string; repoName: string; private: boolean }): Promise<ProjectRepository | null> {
  try {
    return (await graphql.request<{ publishSessionRepository: { repository: ProjectRepository | null } }>(M_PUBLISH_SESSION_REPOSITORY, { ...input, repoName: input.repoName.trim() })).publishSessionRepository.repository;
  } catch (e) {
    if (isSchemaRejection(e)) throw new Error("この center は付け替えに対応していない（center を更新すると使える）");
    throw e;
  }
}

/**
 * Every session's migration state by name (only the sessions that have one). `null`: the center does not tell (an older one;
 * remembered apart from the connections, and not asked again until the sessions' stream reopens). Any other failure is thrown.
 */
export async function sessionMigrations(): Promise<Record<string, RepositoryMigration> | null> {
  const key = await targetKey();
  if (repoSupport.migration(key) === false) return null;
  try {
    const r = await graphql.request<{ sessions: { sessions: { name: string; repositoryMigration: RepositoryMigration | null }[] } }>(Q_SESSION_MIGRATIONS);
    repoSupport.setMigration(key, true);
    return Object.fromEntries(r.sessions.sessions.flatMap((s) => (s.repositoryMigration ? [[s.name, s.repositoryMigration] as const] : [])));
  } catch (e) {
    if (!isSchemaRejection(e)) throw e;
    repoSupport.setMigration(key, false);
    return null;
  }
}
