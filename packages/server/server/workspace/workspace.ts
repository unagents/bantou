import { execFile } from "node:child_process";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { capDir } from "../utils/paths";
import { stateStore } from "../stores/state";

/**
 * MCP tool `prepare_workspace`。worker の作業の環境（cap の origin と、worker の dir の worktree）を用意する。
 *   <cap の path>/origin/        cap に 1 個。無ければ clone（repo 在り）か git init + 空の commit（repo 無し）。在れば触らない（fetch もしない）
 *   <cap の path>/<worker の id>/ worker の dir そのものを worktree にする（branch は bantou/<worker の id>）
 * 道具の役目は origin と worktree を用意する所まで。git の使い方（fetch・merge・push）には関わらない。
 */

export type OriginKind = "cloned" | "initialized" | "existing";

export interface PrepareResult {
  /** worker の dir（worktree の root）。 */
  path: string;
  /** bantou/<worker の id>。 */
  branch: string;
  origin: OriginKind;
  /** worktree の先頭の commit。 */
  head: string;
}

export type PrepareErrorKind = "not_empty" | "invalid_repo" | "repo_mismatch" | "clone_failed" | "git_failed";

export class PrepareError extends Error {
  constructor(
    readonly kind: PrepareErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** origin の dir の名前（cap に 1 個）。 */
export const ORIGIN_DIR = "origin";

/** worker の branch の名前。 */
export const workerBranch = (workerId: string): string => `bantou/${workerId}`;

// -- repo の検査 ---------------------------------------------------------------------

const URL_SCHEME = /^(https?|ssh):\/\/./i;
/** `<user>@<host>:<path>`（scp 形）。user・host に `/`・`:`・`@` を含まない。 */
const SCP_LIKE = /^[^/:@]+@[^/:@]+:.+$/;

/** repo を受けるか。受けなければ理由の文、受ければ undefined。 */
export function checkRepo(repo: string): string | undefined {
  if (repo === "") return "repo が空";
  if (repo.startsWith("-")) return "repo は - で始められない";
  if (/[\0\r\n\s]/.test(repo)) return "repo に NUL・改行・空白は使えない";
  if (URL_SCHEME.test(repo) || SCP_LIKE.test(repo)) return undefined;
  return "repo は https://・http://・ssh:// の URL か <user>@<host>:<path> の形だけを受ける";
}

/**
 * 文の中の URL の認証の値を伏せる。URL は scheme:// から空白・引用符・<> の手前まで（git の文の `'<url>/'` の形を含む）。
 * userinfo（scheme://user:pass@ の user:pass、scheme://token@ の token）は `***@` に、
 * query と fragment（?access_token=… や #… から URL の終わりまで）は `?***` に伏せる。
 */
export function redactCredentials(s: string): string {
  return s.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s'"<>]*)/gi, (_m, scheme: string, rest: string) => {
    const cut = rest.search(/[?#]/);
    const head = cut === -1 ? rest : rest.slice(0, cut);
    const mark = cut === -1 ? "" : "?***";
    // authority（最初の / の手前）に @ が在れば、最後の @ までを伏せる
    const slash = head.indexOf("/");
    const authority = slash === -1 ? head : head.slice(0, slash);
    const at = authority.lastIndexOf("@");
    return scheme + (at === -1 ? head : `***${head.slice(at)}`) + mark;
  });
}

// -- git -----------------------------------------------------------------------------

/** git の 1 回の実行の上限（clone を含む）。越えたら git_failed / clone_failed として返し、cap の順番を止めない。 */
export const GIT_TIMEOUT_MS = 10 * 60_000;

interface GitOut {
  stdout: string;
}

/** git を shell を通さず引数の列で起こす。端末への問いは切る（GIT_TERMINAL_PROMPT=0、stdin は閉じる）。失敗は stderr の最後の行を持つ Error。 */
function git(args: string[], cwd?: string): Promise<GitOut> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err) {
          const lines = String(stderr).trim().split("\n").filter((l) => l.trim() !== "");
          const msg = lines.length > 0 ? lines[lines.length - 1]! : err.message;
          reject(new Error(msg.trim()));
          return;
        }
        resolve({ stdout: String(stdout) });
      },
    );
    child.stdin?.end();
  });
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false);

/** git の失敗を git_failed にする（文は 1 行、認証の値は伏せる）。 */
async function step<T>(what: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof PrepareError) throw e;
    throw new PrepareError("git_failed", redactCredentials(`${what}: ${errMsg(e)}`).replace(/\s*\n\s*/g, " "));
  }
}

/** origin の元（remote origin の URL。insteadOf の書き換え前の、clone の時に渡した値）。無ければ undefined。 */
async function originUrl(origin: string): Promise<string | undefined> {
  try {
    const u = (await git(["-C", origin, "config", "--get", "remote.origin.url"])).stdout.trim();
    return u === "" ? undefined : u;
  } catch {
    return undefined;
  }
}

/**
 * worker の dir が既にこの cap の origin の worktree か（2 回目の呼び出し）。
 * dir の .git が file で、worktree の root が dir そのもので、共通の git dir が origin の .git である時だけ true
 * （dir の上の別の repo を拾わない）。
 */
async function isOwnWorktree(dir: string, origin: string): Promise<boolean> {
  try {
    const st = await lstat(join(dir, ".git"));
    if (!st.isFile()) return false;
    const out = (await git(["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"])).stdout.trim().split("\n");
    const [top, common] = [out[0]?.trim(), out[1]?.trim()];
    if (top === undefined || common === undefined) return false;
    const [realTop, realCommon, realDir, realOriginGit] = await Promise.all([realpath(top), realpath(common), realpath(dir), realpath(join(origin, ".git"))]);
    return realTop === realDir && realCommon === realOriginGit;
  } catch {
    return false;
  }
}

/** 空の dir か（無い dir は空として扱う。worktree add が作る）。 */
async function isEmptyDir(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length === 0;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}

// -- cap ごとの順番 ------------------------------------------------------------------

const chains = new Map<string, Promise<void>>();

/** 同じ cap の処理を 1 本ずつ順に行う（前の処理が失敗しても次は走る）。 */
function serial<T>(key: string, f: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const p = prev.then(f);
  const tail = p.then(
    () => {},
    () => {},
  );
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return p;
}

// -- 本体 ----------------------------------------------------------------------------

/**
 * worker の作業の環境を用意する。cap の名前と worker の dir は server の記録（cap の state.json）から引く。
 * 失敗は PrepareError（kind と 1 行の文）。
 */
export async function prepareWorkspace(ws: string, workerId: string, repo?: string): Promise<PrepareResult> {
  if (repo !== undefined) {
    const bad = checkRepo(repo);
    if (bad !== undefined) throw new PrepareError("invalid_repo", bad);
  }
  const hit = await stateStore(ws).findByWorkerId(workerId);
  if (hit === undefined) throw new PrepareError("git_failed", `worker の記録が無い: ${workerId}`);
  const cap = capDir(ws, hit.capName);
  const dir = hit.dir;
  const origin = join(cap, ORIGIN_DIR);
  const branch = workerBranch(workerId);

  return serial(cap, async () => {
    const originExists = await exists(origin);

    // 2 回目の呼び出し: 既にこの cap の origin の worktree なら何も変えない
    if (originExists && (await isOwnWorktree(dir, origin))) {
      if (repo !== undefined && (await originUrl(origin)) !== repo) throw new PrepareError("repo_mismatch", "origin の元と違う repo が渡された");
      const head = (await step("worktree の先頭を読めない", () => git(["-C", dir, "rev-parse", "HEAD"]))).stdout.trim();
      return { path: dir, branch, origin: "existing", head };
    }

    if (!(await isEmptyDir(dir))) throw new PrepareError("not_empty", "worker の dir が空でない");

    let kind: OriginKind;
    let base: string;
    if (originExists) {
      if (repo !== undefined && (await originUrl(origin)) !== repo) throw new PrepareError("repo_mismatch", "origin の元と違う repo が渡された");
      kind = "existing";
      // clone した origin は remote の既定の branch、git init した origin は今の commit
      base = (await originUrl(origin)) !== undefined ? "origin/HEAD" : "HEAD";
    } else {
      try {
        if (repo !== undefined) {
          try {
            await git(["clone", "--", repo, origin]);
          } catch (e) {
            throw new PrepareError("clone_failed", redactCredentials(`git clone に失敗: ${errMsg(e)}`).replace(/\s*\n\s*/g, " "));
          }
          kind = "cloned";
          base = "origin/HEAD";
        } else {
          await step("git init に失敗", () => git(["init", "--", origin]));
          // commit の無い repo からは worktree を作れないので、空の commit を 1 個作る。
          // git の identity が無い host でも通るよう、この 1 回だけ -c で名前を渡す（origin の config には書かない。worker の commit には効かない）
          await step("空の commit を作れない", () =>
            git(["-C", origin, "-c", "user.name=bantou", "-c", "user.email=bantou@localhost", "commit", "--allow-empty", "-m", "bantou: init"]),
          );
          kind = "initialized";
          base = "HEAD";
        }
        await step("origin の HEAD を branch から外せない", () => git(["-C", origin, "checkout", "--detach"]));
      } catch (e) {
        // この呼び出しで作りかけた origin は残さない（残ると次の呼び出しが既存の origin として扱い、直らない）
        await rm(origin, { recursive: true, force: true }).catch(() => {});
        throw e;
      }
    }

    await step("worktree を作れない", () => git(["-C", origin, "worktree", "add", "-b", branch, dir, base]));
    const head = (await step("worktree の先頭を読めない", () => git(["-C", dir, "rev-parse", "HEAD"]))).stdout.trim();
    return { path: dir, branch, origin: kind, head };
  });
}
