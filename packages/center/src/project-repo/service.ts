/**
 * リポジトリの接続を center の口（MCP の道具・GraphQL）へ出す service（#226）。
 * 台帳（connections.ts）と、種類ごとの実装（gitea.ts と、github/connect.ts = #225）を 1 つに束ねる。
 * 返す物に秘密の値（token・password・OTP・device code）は入らない。
 */
import type { Logger } from "../log.js";
import { RepoError, type RemoteRepo, type RepoConnectionInfo, type RepoConnections } from "./contract.js";
import { createRepoConnectionStore } from "./connections.js";
import { createGitea, type GiteaConnectInput, type GiteaConnectResult, type GiteaDisconnectResult } from "./gitea.js";
import { createGithub, type FetchLike, type Github, type GithubAppConfig } from "./github/index.js";

/** 切断の結果（種類を問わない形。Gitea の token の後始末の結果を含む）。 */
export type RepoDisconnectResult = GiteaDisconnectResult;

export interface RepoService {
  /** 接続の台帳（契約。#224・#227 が provider・gitAuth を引く）。 */
  connections: RepoConnections;
  list(): RepoConnectionInfo[];
  /** Gitea を接続する（password・OTP はこの呼び出しの間だけ使い、保存しない）。 */
  connectGitea(input: GiteaConnectInput): Promise<GiteaConnectResult>;
  /** 接続を外す（外した先の token の後始末の結果を返す）。 */
  disconnect(id: string): Promise<RepoDisconnectResult>;
  /** 接続で見えるリポジトリの一覧。 */
  listRepos(id: string): Promise<RemoteRepo[]>;
  /** GitHub の接続の追加（device flow。画面用の口だけが使う。#225）。GitHub App が設定されていない center では、始める所で RepoError("failed")。 */
  github: Pick<Github, "startConnect" | "connectStatus" | "completeConnect" | "cancelConnect" | "installations" | "addInstallations" | "close">;
}

/** GitHub の接続の設定。app は今の center の設定（config の `github`）を返す。他は test が差し替える物。 */
export interface RepoServiceGithubDeps {
  app: () => GithubAppConfig | undefined;
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  webBase?: string;
  apiBase?: string;
  maxFlows?: number;
}

export function createRepoService(deps: { stateDir: string; log?: Logger; fetch?: typeof fetch; timeoutMs?: number; github?: RepoServiceGithubDeps }): RepoService {
  const store = createRepoConnectionStore(deps.stateDir, deps.log);
  const gitea = createGitea({ store, ...(deps.log ? { log: deps.log } : {}), ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}) });
  // 設定が無い center でも作る（既に在る GitHub の接続の一覧・切断は動く。使う所で「設定されていない」と断る）
  const github = createGithub({ store, app: () => undefined, ...(deps.github ?? {}), ...(deps.log ? { log: deps.log } : {}) });
  return {
    connections: store,
    github,
    list: () => store.list(),
    connectGitea: (input) => gitea.connect(input),
    async disconnect(id) {
      const info = store.get(id);
      if (!info) throw new RepoError("no_connection", "接続が無い");
      if (info.kind === "gitea") return gitea.disconnect(id);
      if (info.kind === "github") return github.disconnect(id);
      // 後始末の実装が無い種類は、台帳から外すだけ
      await store.remove(id);
      return { id, removed: true, remoteToken: "none" };
    },
    async listRepos(id) {
      const info = store.get(id);
      if (!info) throw new RepoError("no_connection", "接続が無い");
      const provider = store.provider(info.kind);
      if (!provider) throw new RepoError("failed", `この center は ${info.kind} の接続を扱えない`);
      return provider.listRepos(id);
    },
  };
}
