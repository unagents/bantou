import { RepoError, type ProjectRepository, type RepoConnections, type RepoLayout, type RepositoryChoice } from "./contract.js";

/** 作成の口が選んだリポジトリを置く段取り。repository = 記録に持つ定義、place = 置き場を作る（失敗したら repo/ を残さない）。 */
export interface RepositoryPlan {
  repository: ProjectRepository;
  place(layout: RepoLayout, projectPath: string): Promise<void>;
}

/**
 * 選び方（省略 = ローカル git）から段取りを決める。何かを作る前に呼ぶ:
 * 接続の台帳が無い・接続が無い・その種類の実装が無い = no_connection、接続し直しが要る = needs_reauth で断る。
 */
export function planRepository(choice: RepositoryChoice | undefined, connections: RepoConnections | undefined): RepositoryPlan {
  const c = choice ?? { mode: "local" };
  if (c.mode === "local") return { repository: { layout: 1, ref: { kind: "local" } }, place: (layout, projectPath) => layout.initLocal(projectPath) };
  const conn = connections?.get(c.connection);
  if (!conn) throw new RepoError("no_connection", `接続が無い: ${c.connection}`);
  if (conn.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る: ${conn.label}`);
  const provider = connections?.provider(conn.kind);
  if (!provider) throw new RepoError("no_connection", `接続の種類が使えない: ${conn.kind}`);
  const target = { owner: c.owner, name: c.name };
  return {
    repository: { layout: 1, ref: { kind: conn.kind, connection: conn.id, ...target } },
    place: async (layout, projectPath) => {
      // 新規に作る: 接続の先に作ってから取得する（private 省略 = true）
      if (c.mode === "new") await provider.createRepo(conn.id, { ...target, private: c.private ?? true });
      // 取得の認証は使い終わりに cloneInto が片付ける（失敗しても）
      await layout.cloneInto(projectPath, await provider.gitAuth(conn.id, target));
    },
  };
}
