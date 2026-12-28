import { join } from "node:path";
import { REPO_DIR, type ProjectRepository } from "./contract.js";

/**
 * session の起点（cap の cwd）。記録に repository が在れば <path>/repo、無ければ今まで通り path（この仕組みの前の session）。
 * path はプロジェクトのパスのまま変えない（一覧・重なりの検査・center の自前の file の置き場は path で見る）。
 */
export const sessionCwd = (s: { path: string; repository?: ProjectRepository | null | undefined }): string => (s.repository ? join(s.path, REPO_DIR) : s.path);
