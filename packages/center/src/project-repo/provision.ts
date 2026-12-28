import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { REPO_DIR, RepoError, type ProjectRepository, type RepoConnections, type RepoLayout, type RepositoryChoice } from "./contract.js";

/**
 * 作成の口が選んだリポジトリを置く段取り。repository = 記録に持つ定義、place = 置き場を作る（失敗したら repo/ を残さない）。
 * place の答え: created = 今作った、reused = 既に在った版 1 の置き場をそのまま使った（中身に触っていない。消してはいけない）。
 */
export interface RepositoryPlan {
  repository: ProjectRepository;
  place(layout: RepoLayout, projectPath: string): Promise<"created" | "reused">;
}

/**
 * 選び方（省略 = ローカル git）から段取りを決める。何かを作る前に呼ぶ:
 * 接続の台帳が無い・接続が無い・その種類の実装が無い = no_connection、接続し直しが要る = needs_reauth で断る。
 *
 * 既に repo/ が在る時（session の削除は path を消さないので、同じ path で作り直すと在る）:
 * - ローカル git（省略・local）: 版 1 の形（RepoLayout.exists）ならそのまま使う。違う形は layout_conflict（initLocal が断る）。
 * - existing・new: 常に layout_conflict（接続の先に作る前に断る）。
 */
export function planRepository(choice: RepositoryChoice | undefined, connections: RepoConnections | undefined): RepositoryPlan {
  const c = choice ?? { mode: "local" };
  if (c.mode === "local") {
    return {
      repository: { layout: 1, ref: { kind: "local" } },
      place: async (layout, projectPath) => {
        if (await layout.exists(projectPath)) return "reused";
        await layout.initLocal(projectPath);
        return "created";
      },
    };
  }
  const conn = connections?.get(c.connection);
  if (!conn) throw new RepoError("no_connection", `接続が無い: ${c.connection}`);
  if (conn.state === "needs-reauth") throw new RepoError("needs_reauth", `接続し直しが要る: ${conn.label}`);
  const provider = connections?.provider(conn.kind);
  if (!provider) throw new RepoError("no_connection", `接続の種類が使えない: ${conn.kind}`);
  const target = { owner: c.owner, name: c.name };
  return {
    repository: { layout: 1, ref: { kind: conn.kind, connection: conn.id, ...target } },
    place: async (layout, projectPath) => {
      const repo = join(projectPath, REPO_DIR);
      if (await lstat(repo).then(() => true, () => false)) throw new RepoError("layout_conflict", `置き場に既に物が在る: ${repo}`);
      // 新規に作る: 接続の先に作ってから取得する（private 省略 = true）
      if (c.mode === "new") await provider.createRepo(conn.id, { ...target, private: c.private ?? true });
      // 取得の認証は使い終わりに cloneInto が片付ける（失敗しても）
      await layout.cloneInto(projectPath, await provider.gitAuth(conn.id, target));
      return "created";
    },
  };
}
