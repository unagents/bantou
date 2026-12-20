/** CLI と同じ設定ファイルから、新規会話の認証用 project を補う。キーは読まず、SDK に認証を任せる。 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function jaiAuthOptions<T extends object>(options: T & { project?: string; resume?: string }, env: NodeJS.ProcessEnv = process.env): T & { project?: string; resume?: string } {
  // 再開時は SDK が保存済み session.project を使う。明示指定にも介入しない。
  if (options.project !== undefined || options.resume !== undefined) return options;
  const home = env.HOME || env.USERPROFILE || ".";
  const file = join(env.XDG_CONFIG_HOME || join(home, ".config"), "jai-tui", "config.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return options;
    throw new Error("Cannot read jai-tui config for authentication");
  }
  let config: unknown;
  try { config = JSON.parse(text); }
  catch { throw new Error("Invalid jai-tui config for authentication"); }
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error("Invalid jai-tui config for authentication");
  }
  const project = (config as { project?: unknown }).project;
  if (project === undefined || project === null) return options;
  if (typeof project !== "string") throw new Error("Invalid jai-tui project for authentication");
  return { ...options, project };
}
