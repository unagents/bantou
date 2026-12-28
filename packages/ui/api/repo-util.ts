// The project's repository and the connections to GitHub / Gitea (docs/design/project-repository.md 3.3・4): the documents, the
// answers' types and the texts of the screens. Pure (no Tauri / Nuxt import), so it is tested on its own; the calls are in `repo.ts`.
// A center before this (no `repoConnections`) rejects every document here: `repoSupport` remembers it per center, and the screens
// stay as they were (the create dialog keeps its folder field).

export type RepoKind = "github" | "gitea";

/** One connection of the center (`repoConnections`). It never carries a secret. */
export interface RepoConnection {
  id: string;
  kind: string;
  /** Gitea: `user@host`. GitHub: the org's login. */
  label: string;
  baseUrl: string;
  /** The owners a repository can be made under. */
  owners: string[];
  /** `ok` / `needs-reauth` */
  state: string;
  reason: string | null;
}
export interface RemoteRepo {
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string | null;
}
export interface GiteaConnectResult {
  connection: RepoConnection;
  remainingToken: string | null;
  message: string | null;
}
export interface RepoDisconnectResult {
  id: string;
  removed: boolean;
  /** `deleted` / `remains` / `none` */
  remoteToken: string;
  tokenName: string | null;
  message: string | null;
}
export interface GithubInstallation {
  installationId: string;
  login: string;
  acceptable: boolean;
  reason: string | null;
  /** The connection this org already has (choosing it updates that one). */
  connection: string | null;
}
export interface GithubConnectFlow {
  flowId: string;
  /** `waiting` / `authorized` / `expired` / `denied` / `failed` */
  state: string;
  userCode: string | null;
  verificationUri: string | null;
  expiresAt: number;
  installUrl: string;
  login: string | null;
  installations: GithubInstallation[] | null;
  message: string | null;
}
export interface GithubInstallations {
  login: string;
  /** Where the GitHub App is put on an org. null: the center does not tell (an older one, or no GitHub App). */
  installUrl: string | null;
  installations: GithubInstallation[];
}
/** The repository of a project (`Session.repository`). */
export interface ProjectRepository {
  layout: number;
  ref: { kind: string; connection: string | null; owner: string | null; name: string | null };
}
/** A session on its way to the new layout (`Session.repositoryMigration`): `prepared` / `blocked` (with the center's reason). */
export interface RepositoryMigration {
  state: string;
  reason: string | null;
}
/** What the create dialog chose. `local` is not sent (the center makes a local git when nothing is said). */
export type RepositoryChoice =
  | { mode: "local" }
  | { mode: "existing"; connection: string; owner: string; name: string }
  | { mode: "new"; connection: string; owner: string; name: string; private: boolean };

// -- documents ----------------------------------------------------------------------------------------------------------

const REPO_CONNECTION_FIELDS = "id kind label baseUrl owners state reason";
const GITHUB_INSTALLATION_FIELDS = "installationId login acceptable reason connection";
const GITHUB_FLOW_FIELDS = `flowId state userCode verificationUri expiresAt installUrl login installations { ${GITHUB_INSTALLATION_FIELDS} } message`;

export const Q_REPO_CONNECTIONS = `query RepoConnections { repoConnections { ${REPO_CONNECTION_FIELDS} } }`;
export const Q_REPO_CONNECTION_REPOS = "query RepoConnectionRepos($connection: String!) { repoConnectionRepos(connection: $connection) { owner name private defaultBranch } }";
/** The password and the code go only in the variables; they are never logged and never kept. */
export const M_CONNECT_GITEA = `mutation ConnectGitea($baseUrl: String!, $username: String!, $password: String!, $otp: String) { connectGitea(baseUrl: $baseUrl, username: $username, password: $password, otp: $otp) { connection { ${REPO_CONNECTION_FIELDS} } remainingToken message } }`;
export const M_DISCONNECT_REPO_CONNECTION = "mutation DisconnectRepoConnection($id: String!) { disconnectRepoConnection(id: $id) { id removed remoteToken tokenName message } }";
export const M_START_GITHUB_CONNECT = `mutation StartGithubConnect { startGithubConnect { ${GITHUB_FLOW_FIELDS} } }`;
export const Q_GITHUB_CONNECT_STATUS = `query GithubConnectStatus($flowId: String!) { githubConnectStatus(flowId: $flowId) { ${GITHUB_FLOW_FIELDS} } }`;
export const M_COMPLETE_GITHUB_CONNECT = `mutation CompleteGithubConnect($flowId: String!, $installationIds: [String!]!) { completeGithubConnect(flowId: $flowId, installationIds: $installationIds) { ${REPO_CONNECTION_FIELDS} } }`;
export const M_CANCEL_GITHUB_CONNECT = "mutation CancelGithubConnect($flowId: String!) { cancelGithubConnect(flowId: $flowId) }";
export const Q_GITHUB_INSTALLATIONS = `query GithubInstallations($connection: String!) { githubInstallations(connection: $connection) { login installUrl installations { ${GITHUB_INSTALLATION_FIELDS} } } }`;
/** The same for a center whose answer has no `installUrl`. */
export const Q_GITHUB_INSTALLATIONS_PLAIN = `query GithubInstallationsPlain($connection: String!) { githubInstallations(connection: $connection) { login installations { ${GITHUB_INSTALLATION_FIELDS} } } }`;
export const M_ADD_GITHUB_INSTALLATIONS = `mutation AddGithubInstallations($connection: String!, $installationIds: [String!]!) { addGithubInstallations(connection: $connection, installationIds: $installationIds) { ${REPO_CONNECTION_FIELDS} } }`;
/** One session's repository. A request of its own: a center without the field rejects only this one. */
export const Q_SESSION_REPOSITORY = "query SessionRepository($name: String!) { session(name: $name) { name repository { layout ref { kind connection owner name } } } }";
/** Every session's migration state. A request of its own (not the session list's, not `SessionRepository`): a center without the field rejects only this one. */
export const Q_SESSION_MIGRATIONS = "query SessionMigrations { sessions { sessions { name repositoryMigration { state reason } } } }";
/** A local git's repository goes to a new one at a connection (the only direction). The answer carries the session's repository as it is now. */
export const M_PUBLISH_SESSION_REPOSITORY =
  "mutation PublishSessionRepository($name: String!, $connection: String!, $owner: String!, $repoName: String!, $private: Boolean) { publishSessionRepository(name: $name, connection: $connection, owner: $owner, repoName: $repoName, private: $private) { name repository { layout ref { kind connection owner name } } } }";

// -- what is known about a center -------------------------------------------------------------------------------------------

/** Per center (`key` = the endpoint's URL): false = it has no repository connections (an older one). Absent: not asked yet. */
const support = new Map<string, boolean>();
/** The same for `Session.repositoryMigration` (a center may have the connections and not this field). */
const migrations = new Map<string, boolean>();
export const repoSupport = {
  get: (key: string): boolean | undefined => support.get(key),
  set: (key: string, v: boolean): void => void support.set(key, v),
  migration: (key: string): boolean | undefined => migrations.get(key),
  setMigration: (key: string, v: boolean): void => void migrations.set(key, v),
  /** The center at the same URL may be another version now (the sessions' stream reopened): ask again. */
  reset: (): void => (support.clear(), migrations.clear()),
};

// -- texts --------------------------------------------------------------------------------------------------------------

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error:\s*/, "").replace(/^.*?OPERATION_FAILED:?\s*/, "");

/** `extensions.repoCode` of a refused repository operation (no_connection, needs_reauth, exists, not_found, forbidden, git_unavailable, layout_conflict, failed). */
export const repoCodeOf = (e: unknown): string | undefined => {
  const c = (e as { repoCode?: unknown } | null)?.repoCode;
  return typeof c === "string" ? c : undefined;
};

/** A refused repository operation as the screens say it: the center's own sentence, with what to do where the code tells it. */
export function repoErrorText(e: unknown): string {
  const m = messageOf(e);
  switch (repoCodeOf(e)) {
    case "needs_reauth":
      // the center's own sentence often says it already: it is not said twice
      return `${m.startsWith("接続し直しが要る") ? m : `接続し直しが要る（${m}）`}。center の設定 → リポジトリ で接続し直す`;
    case "no_connection":
      return `選んだ接続が無い（外されている）。選び直す: ${m}`;
    default:
      return m;
  }
}
/** The same for a failed create: null when the failure is not about the repository (the dialog's own text is used). */
export const repoRefusalText = (e: unknown): string | null => (repoCodeOf(e) ? repoErrorText(e) : null);

/** An error's text that is safe to show after a secret was sent: when it carries one of the values, it is replaced. */
export function secretSafeErrorText(e: unknown, secrets: string[]): string {
  const m = repoErrorText(e);
  return m && !secrets.some((s) => s !== "" && m.includes(s)) ? m : "接続できなかった";
}

export const repoKindLabel = (kind: string): string => (kind === "github" ? "GitHub" : kind === "gitea" ? "Gitea" : kind === "local" ? "ローカル git" : kind);

export const needsReauth = (c: Pick<RepoConnection, "state">): boolean => c.state !== "ok";
export const connectionStateText = (c: Pick<RepoConnection, "state" | "reason">): string =>
  c.state === "ok" ? "接続済み" : `接続し直しが要る${c.reason ? `: ${c.reason}` : ""}`;

/** What a Gitea connect answered. */
export function giteaConnectedText(r: GiteaConnectResult): string {
  const head = `「${r.connection.label}」を接続した`;
  if (!r.remainingToken) return head;
  return `${head}\n前の token「${r.remainingToken}」は Gitea の側に残っている${r.message ? `。${r.message}` : ""}`;
}

/** What removing a connection did, on the center and on the other side. */
export function disconnectResultText(c: Pick<RepoConnection, "kind" | "label">, r: RepoDisconnectResult): string {
  if (!r.removed) return `「${c.label}」は既に外されていた`;
  const head = `「${c.label}」を外した`;
  const tail = r.message ? `\n${r.message}` : "";
  if (c.kind === "github") {
    return r.remoteToken === "none"
      ? `${head}。同じ GitHub の利用者の接続が他に在るので、center の token は残した（GitHub の側の承認も残っている）${tail}`
      : `${head}。GitHub の側の承認は残っている${tail}`;
  }
  if (r.remoteToken === "deleted") return `${head}。Gitea の側の token も消した${tail}`;
  if (r.remoteToken === "remains") return `${head}。Gitea の側の token${r.tokenName ? `「${r.tokenName}」` : ""}は消せずに残っている${tail}`;
  return `${head}（消す token は無かった）${tail}`;
}

/** The 6-digit code of a TOTP account: optional, digits only. */
export const otpError = (otp: string): string | null => (otp.trim() === "" || /^\d{6}$/.test(otp.trim()) ? null : "コードは 6 桁の数字");

export const GITHUB_FLOW_DONE = ["expired", "denied", "failed"];
export function githubFlowText(f: Pick<GithubConnectFlow, "state" | "message" | "login">): string {
  switch (f.state) {
    case "waiting":
      return "GitHub での承認を待っている";
    case "authorized":
      return `GitHub の利用者 ${f.login ?? ""} で承認された`;
    case "expired":
      return `コードの期限が切れた${f.message ? `（${f.message}）` : ""}`;
    case "denied":
      return `GitHub で承認が断られた${f.message ? `（${f.message}）` : ""}`;
    default:
      return f.message ?? "接続できなかった";
  }
}
/** How often the flow's state is read while it waits for the user (not after: an authorized read asks GitHub every time). */
export const githubPollMs = (hidden: boolean): number => (hidden ? 10_000 : 3_000);

// -- the create dialog -----------------------------------------------------------------------------------------------------

export interface RepoRow extends RemoteRepo {
  connection: string;
  connectionLabel: string;
  kind: string;
}
export const repoRowKey = (r: Pick<RepoRow, "connection" | "owner" | "name">): string => `${r.connection}\n${r.owner}\n${r.name}`;

/** The repositories of every connection in one list (connection order, then owner / name). */
export function mergeRepoRows(parts: { connection: RepoConnection; repos: RemoteRepo[] }[]): RepoRow[] {
  return parts.flatMap((p) =>
    [...p.repos]
      .sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`))
      .map((r) => ({ ...r, connection: p.connection.id, connectionLabel: p.connection.label, kind: p.connection.kind })),
  );
}
/** Narrow by every word typed (owner / name / the connection's label; no case). */
export function filterRepoRows(rows: RepoRow[], query: string): RepoRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.owner}/${r.name} ${r.connectionLabel}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Where a new repository can be made: each owner of each connection. */
export interface RepoTarget {
  value: string;
  label: string;
  connection: string;
  owner: string;
  disabled: boolean;
  description?: string;
}
export function repoTargets(connections: RepoConnection[]): RepoTarget[] {
  return connections.flatMap((c) =>
    c.owners.map((owner) => ({
      value: `${c.id}\n${owner}`,
      label: `${repoKindLabel(c.kind)} ${c.label} / ${owner}`,
      connection: c.id,
      owner,
      disabled: needsReauth(c),
      ...(needsReauth(c) ? { description: connectionStateText(c) } : {}),
    })),
  );
}

export type RepoMode = "existing" | "new" | "local";
/** Why the create is off for the repository choice (null: fine), and what is sent. */
export function repoChoiceOf(
  mode: RepoMode,
  s: { connections: number; picked: RepoRow | null; target: RepoTarget | null; newName: string; private: boolean },
): { block: string | null; choice: RepositoryChoice } {
  const local: RepositoryChoice = { mode: "local" };
  if (mode === "local") return { block: null, choice: local };
  if (s.connections === 0) return { block: "GitHub・Gitea の接続が無い（「まだ用意しない」なら作成できる）", choice: local };
  if (mode === "existing") {
    if (!s.picked) return { block: "リポジトリを選ぶと作成できる", choice: local };
    return { block: null, choice: { mode: "existing", connection: s.picked.connection, owner: s.picked.owner, name: s.picked.name } };
  }
  if (!s.target) return { block: "作る先を選ぶと作成できる", choice: local };
  const name = s.newName.trim();
  if (!name) return { block: "リポジトリの名前を入れると作成できる", choice: local };
  return { block: null, choice: { mode: "new", connection: s.target.connection, owner: s.target.owner, name, private: s.private } };
}

// -- 付け替え (a local git goes to a new remote repository) ----------------------------------------------------------------------

/** Where a local git can go now: the owners of the connections that are fine. */
export const publishTargets = (connections: RepoConnection[]): RepoTarget[] => repoTargets(connections).filter((t) => !t.disabled);
/** Why the 付け替え cannot be asked for yet (null: fine). */
export function publishBlock(s: { target: RepoTarget | null; repoName: string }): string | null {
  if (!s.target) return "付け替え先を選ぶ";
  if (!s.repoName.trim()) return "リポジトリの名前を入れる";
  return null;
}
/** What the confirm step says before anything is done: the destination, then what happens and what does not. */
export function publishConfirmLines(s: { target: RepoTarget; repoName: string; private: boolean }): { head: string; lines: string[] } {
  return {
    head: `${s.target.label}/${s.repoName.trim()}（${s.private ? "private" : "public"}）へ付け替えますか`,
    lines: [
      "付け替え先に新しいリポジトリを作り、今の全部の branch と tag を送る",
      "プロジェクトの名前・フォルダ・会話は変わらない（session は動いたまま）",
      "この画面からは元（ローカル git）へ戻せない",
    ],
  };
}

// -- the move to the new layout -----------------------------------------------------------------------------------------------

/** The project settings' note of a session on its way to the new layout. `warn`: it could not be prepared (the center's reason is in the text). */
export function migrationNote(m: RepositoryMigration | null | undefined): { warn: boolean; text: string; sub: string | null } | null {
  if (!m) return null;
  if (m.state === "prepared") return { warn: false, text: "この session は、次に手が空いた時のリセッションで新しい配置（repo/ 起点）へ移る", sub: null };
  if (m.state === "blocked") return { warn: true, text: `新しい配置（repo/ 起点）へ移せていない: ${m.reason ?? "理由は center が返していない"}`, sub: "旧い配置のまま動く。center の次の起動でもう一度試す" };
  return null;
}
/** The mark of the session list: only a session that could not be prepared (null: no mark). */
export const migrationBlockedTip = (m: RepositoryMigration | null | undefined): string | null => (m?.state === "blocked" ? `新しい配置へ移せていない: ${m.reason ?? "理由は center が返していない"}` : null);

/** The read-only lines of the project settings: the kind, and for a remote one the connection and `owner/name`. */
export function repositoryLines(repo: ProjectRepository, connections: RepoConnection[] | null): { kind: string; connection: string | null; repo: string | null } {
  const r = repo.ref;
  if (r.kind === "local") return { kind: repoKindLabel("local"), connection: null, repo: null };
  const c = connections?.find((x) => x.id === r.connection);
  return {
    kind: repoKindLabel(r.kind),
    connection: c ? c.label : connections ? "（接続が外されている）" : null,
    repo: r.owner && r.name ? `${r.owner}/${r.name}` : null,
  };
}
