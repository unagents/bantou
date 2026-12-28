/**
 * プロジェクトのリポジトリ（#223）の契約。子（#224〜#229）はこの型に合わせる。
 * 設計の記録は docs/design/project-repository.md（14 節がこの file の説明）。
 *
 * 置き場の決まり（配置の版 1）:
 *   <プロジェクトのパス>/repo/.bare    bare のリポジトリ（実体）
 *   <プロジェクトのパス>/repo/.git     file。中身は `gitdir: ./.bare`
 *   <プロジェクトのパス>/repo/main/    main ブランチの作業ツリー
 *   <プロジェクトのパス>/repo/<名前>/  サブエージェント用の作業ツリー（cap が repo/ で `git worktree add` して切る）
 * cap の起点（cwd）は <プロジェクトのパス>/repo。
 *
 * 権限の決まり: bantou（center）の認証情報を repo/ の中（git の設定・remote の URL・credential helper）と
 * cap の環境に残さない。git へは呼び出しごとの一時の値（GitAuth）で渡す。
 */

/** プロジェクトのリポジトリの在りか。1 プロジェクトに 1 つ。 */
export type RepositoryRef =
  /** ローカル git だけ（remote 無し）。指定が無い時・「まだ用意しない」・移行した既存 session。 */
  | { kind: "local" }
  /** GitHub。connection は接続の id（RepoConnectionInfo.id）。owner は org（または利用者）の login。 */
  | { kind: "github"; connection: string; owner: string; name: string }
  /** Gitea。connection は接続の id。owner は org または利用者の名前。 */
  | { kind: "gitea"; connection: string; owner: string; name: string };

/**
 * session の記録（SavedSession.repository）に持つリポジトリの定義。
 * 無い記録 = この仕組みの前の session（cwd は path そのまま。移行は #228）。
 * 在る記録 = cwd は join(path, REPO_DIR)。
 */
export interface ProjectRepository {
  /** 配置の版。今は 1 だけ。 */
  layout: 1;
  ref: RepositoryRef;
}

/** プロジェクトのパスの下の、リポジトリの置き場の名前。 */
export const REPO_DIR = "repo";
/** repo/ の下の、main ブランチの作業ツリーの名前。 */
export const MAIN_WORKTREE = "main";
/** repo/ の下の、bare のリポジトリの名前。 */
export const BARE_DIR = ".bare";

/** 作成の口（session_create・GraphQL の createSession）が受ける、リポジトリの選び方。省略 = { mode: "local" }。 */
export type RepositoryChoice =
  /** まだ用意しない: ローカル git を自動で作る。 */
  | { mode: "local" }
  /** 既存のリポジトリから選ぶ: 取得して置く。 */
  | { mode: "existing"; connection: string; owner: string; name: string }
  /** 新規に作る: 接続の先に作ってから置く。private 省略 = true。 */
  | { mode: "new"; connection: string; owner: string; name: string; private?: boolean };

/** 接続の種類。 */
export type RepoConnectionKind = "github" | "gitea";

/** 接続 1 件（秘密の値は含めない。応答・log に出してよい形）。 */
export interface RepoConnectionInfo {
  id: string;
  kind: RepoConnectionKind;
  /** 画面に出す名前（GitHub は org の login、Gitea は host と利用者）。 */
  label: string;
  /** GitHub: `https://github.com`。Gitea: 設置の URL。 */
  baseUrl: string;
  /** リポジトリを作れる owner（GitHub は追加した org の login。Gitea は利用者と、作れる org）。 */
  owners: string[];
  /** ok = 使える。needs-reauth = 接続し直しが要る（token の期限切れで更新もできない等）。 */
  state: "ok" | "needs-reauth";
  /** needs-reauth の理由（秘密の値を含めない）。 */
  reason?: string;
}

/** 接続の先のリポジトリ 1 件。 */
export interface RemoteRepo {
  owner: string;
  name: string;
  private: boolean;
  /** 空のリポジトリは null。 */
  defaultBranch: string | null;
}

/**
 * git へ渡す一時の認証。呼び出しの間だけ使い、repo/ の設定にも remote の URL にも書かない。
 * url は秘密の値を含まない取得・送信の URL。env は git の process にだけ渡す環境変数（秘密の値はここ）。
 * dispose は使い終わりに必ず呼ぶ（一時 file を作った provider が消す）。
 */
export interface GitAuth {
  url: string;
  env: Record<string, string>;
  dispose(): Promise<void>;
}

/** 接続の種類ごとの実装（#225 = github、#226 = gitea）。投げる Error の message に秘密の値を入れない。 */
export interface RepoProvider {
  kind: RepoConnectionKind;
  /** 接続で見えるリポジトリの一覧。 */
  listRepos(connection: string): Promise<RemoteRepo[]>;
  /** 新規作成。同じ名前が在る時は RepoError("exists")。 */
  createRepo(connection: string, input: { owner: string; name: string; private: boolean }): Promise<RemoteRepo>;
  /** 取得・送信の一時の認証。 */
  gitAuth(connection: string, repo: { owner: string; name: string }): Promise<GitAuth>;
}

/** 接続の台帳（center に 1 つ。接続の追加の流れは provider ごとに違うので、ここには持たない）。 */
export interface RepoConnections {
  list(): RepoConnectionInfo[];
  get(id: string): RepoConnectionInfo | undefined;
  provider(kind: RepoConnectionKind): RepoProvider | undefined;
  remove(id: string): Promise<void>;
}

/** 理由つきの断り。code は画面が文を選ぶ鍵。 */
export type RepoErrorCode =
  /** 接続が無い・消えた。 */
  | "no_connection"
  /** 接続し直しが要る。 */
  | "needs_reauth"
  /** 同じ名前のリポジトリが在る。 */
  | "exists"
  /** リポジトリが無い・見えない。 */
  | "not_found"
  /** 権限が足りない。 */
  | "forbidden"
  /** center の host に git が無い・古い。 */
  | "git_unavailable"
  /** 置き場に既に物が在る（repo/ が在る等）。 */
  | "layout_conflict"
  /** 通信・その他。 */
  | "failed";

export class RepoError extends Error {
  constructor(
    readonly code: RepoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RepoError";
  }
}

/**
 * 置き場を作る・替える操作（#224 が実装。#227・#228 が使う）。
 * どれも、途中で失敗したら作りかけを消して元の状態に戻す（半端な repo/ を残さない）。
 */
export interface RepoLayout {
  /** <projectPath>/repo が配置の版 1 の形で在るか。 */
  exists(projectPath: string): Promise<boolean>;
  /** 空のローカル git（main に空の最初の commit）を置く。repo/ が既に在れば RepoError("layout_conflict")。 */
  initLocal(projectPath: string): Promise<void>;
  /** 接続の先から取得して置く。空のリポジトリは main に空の最初の commit を作る。 */
  cloneInto(projectPath: string, auth: GitAuth): Promise<void>;
  /** ローカル git を、新規作成した先へ送り、remote を付ける（#227）。remote の URL に秘密の値を入れない。 */
  publishTo(projectPath: string, auth: GitAuth): Promise<void>;
}
