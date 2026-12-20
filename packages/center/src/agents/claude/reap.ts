
import { capSessionName } from "../../session-name.js";
import {
  isPidAlive as isPidAliveShared,
  listProcesses as listProcessesShared,
  matchOrphan as matchOrphanShared,
  parsePs as parsePsShared,
  reapOrphans as reapOrphansShared,
  type MatchOptions as SharedMatchOptions,
  type ProcInfo as SharedProcInfo,
  type ReapDeps as SharedReapDeps,
} from "@agent-hand/bantou-agent-bridge/runtime/process";

// process の一覧・孤児の掃除の本体は agent-bridge の `./runtime/process`。ここは claude の remote-control の照合（matchesRc）と、その既定だけを持つ。
export type ProcInfo = SharedProcInfo;
export type MatchOptions = Partial<Pick<SharedMatchOptions, "matchCommand">> & Omit<SharedMatchOptions, "matchCommand">;
export type ReapDeps = Omit<SharedReapDeps, "match"> & { match?: MatchOptions };
export const parsePs = parsePsShared;
export const listProcesses = listProcessesShared;
/** pid が生きているか（signal 0。EPERM は生きている扱い）。conversation/process-guard.ts も使う。 */
export const isPidAlive = isPidAliveShared;

/**
 * argv が `remote-control ... --name <名>` の形か。token 完全一致のみ（foo と foobar を区別する）。
 * <名> は `capSessionName(project)`（今の起動引数）か `project`（変更前に起動した孤児も回収するため）。互換の別名ではなく、プロセス照合を起動引数に合わせたもの。
 * 他のフラグ（--continue 等）は見ない。広い pkill -f 相当の照合はしない。
 */
export function matchesRc(command: string, project: string): boolean {
  const tokens = command.split(/\s+/).filter((t) => t !== "");
  // argv[0] の basename が claude の物だけ（同じ名前の手起こしの別 command を殺さない）。
  if ((tokens[0] ?? "").split("/").pop() !== "claude") return false;
  const names = [capSessionName(project), project];
  // 0.1.101 までの端末の道: `claude --remote-control <名>-cap ...`（親は bantou-pty-wrapper）。token 完全一致。
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === "--remote-control" && names.includes(tokens[i + 1])) return true;
  }
  if (!tokens.includes("remote-control")) return false;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === "--name" && names.includes(tokens[i + 1])) return true;
  }
  return false;
}

/** 同じ project の remote-control の孤児か（純関数）。 */
export function matchOrphan(proc: ProcInfo, project: string, opts: MatchOptions = {}): boolean {
  return matchOrphanShared(proc, project, { ...opts, matchCommand: opts.matchCommand ?? matchesRc });
}

/** 同じ project の remote-control の孤児を止める（SIGTERM → graceMs → SIGKILL）。本体は agent-bridge の runtime。 */
export function reapOrphans(project: string, deps: ReapDeps = {}): Promise<number> {
  return reapOrphansShared(project, { ...deps, match: { ...deps.match, matchCommand: deps.match?.matchCommand ?? matchesRc } });
}
