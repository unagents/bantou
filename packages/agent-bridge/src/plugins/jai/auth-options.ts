/** CLI と同じ設定ファイルから、新規会話の認証用 project を補う。キーは読まず、SDK に認証を任せる。 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JaiStartError } from "./start-failure.ts";

export function jaiAuthOptions<T extends object>(options: T & { project?: string; resume?: string }, env: NodeJS.ProcessEnv = process.env): T & { project?: string; resume?: string } {
  // 再開時は SDK が保存済み session.project を使う。明示指定にも介入しない。
  if (options.project !== undefined || options.resume !== undefined) return options;
  // 環境変数の鍵の組が在る時、SDK は project の鍵を見ない（project を渡すと起動に失敗する）ので補わない。
  if (env.JAI_API_KEY && env.JAI_USER_ID) return options;
  const home = env.HOME || env.USERPROFILE || ".";
  const file = join(env.XDG_CONFIG_HOME || join(home, ".config"), "jai-tui", "config.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return options;
    throw new JaiStartError("auth_config", "Cannot read jai-tui config for authentication");
  }
  let config: unknown;
  try { config = JSON.parse(text); }
  catch { throw new JaiStartError("auth_config", "Invalid jai-tui config for authentication"); }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new JaiStartError("auth_config", "Invalid jai-tui config for authentication");
  }
  const project = (config as { project?: unknown }).project;
  if (project === undefined || project === null) return options;
  if (typeof project !== "string") throw new JaiStartError("auth_config", "Invalid jai-tui project for authentication");
  return { ...options, project };
}
