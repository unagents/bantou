/**
 * 一時チャットを閉じる時の片付け。claude が `--no-session-persistence` でも残す物を消す:
 *   <config>/projects/<project>/<id>/（sub agent の meta.json など）・<config>/session-env/<id>・<config>/file-history/<id>
 * 消すのは、center が起動の時に決めた id（UUID の形）の dir だけ。symlink は辿らず（消さず）、project の dir そのものには触らない。
 * <config> は CLAUDE_CONFIG_DIR（あれば）、無ければ ~/.claude。失敗しても例外は投げない。
 */
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const claudeConfigDirOf = (env: NodeJS.ProcessEnv = process.env): string => (env.CLAUDE_CONFIG_DIR ? env.CLAUDE_CONFIG_DIR : join(homedir(), ".claude"));

/** 本物の dir（symlink でない）だけを消す。消したら true。 */
function rmRealDir(path: string): boolean {
  try {
    if (!lstatSync(path).isDirectory()) return false;
    rmSync(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export function removeTempClaudeFiles(claudeSessionId: string, opts: { configDir?: string; env?: NodeJS.ProcessEnv } = {}): number {
  if (!UUID.test(claudeSessionId)) return 0;
  const cfg = opts.configDir ?? claudeConfigDirOf(opts.env);
  let n = 0;
  if (rmRealDir(join(cfg, "session-env", claudeSessionId))) n++;
  if (rmRealDir(join(cfg, "file-history", claudeSessionId))) n++;
  const projects = join(cfg, "projects");
  let names: string[] = [];
  try {
    names = readdirSync(projects);
  } catch {
    return n;
  }
  for (const name of names) {
    const proj = join(projects, name);
    try {
      if (!lstatSync(proj).isDirectory()) continue; // project が symlink なら辿らない
    } catch {
      continue;
    }
    if (rmRealDir(join(proj, claudeSessionId))) n++;
  }
  return n;
}
