/**
 * プロジェクトのリポジトリの置き場（配置の版 1）を作る実装（#224）。契約は contract.ts の RepoLayout。
 *
 *   <プロジェクトのパス>/repo/.bare    bare のリポジトリ
 *   <プロジェクトのパス>/repo/.git     file（`gitdir: ./.bare`）
 *   <プロジェクトのパス>/repo/main/    作業ツリー（ローカル git は main、取得した物は先の既定のブランチ）
 *
 * 決め:
 * - git 2.36 で動く形にする（`git worktree add --orphan`・`git init --initial-branch` を使わない）。
 * - 空の最初の commit の作者は、その commit の時だけ環境変数で渡す。repo の設定に user.name / user.email を書かない
 *   （cap が後で作る commit の作者は、host の git の設定のまま）。
 * - 取得・fetch は host の credential helper を外して走らせる（bantou の認証情報が host の keychain 等に残り、cap がそのまま使える形になるのを避ける）。
 *   外すのは GitAuth.env の側（provider が `GIT_CONFIG_COUNT` の先頭に空の `credential.helper` を置く）。ここで `-c credential.helper=` を足してはならない:
 *   git は環境変数の設定の後に `-c` を読むので、provider が環境変数で足した helper まで消える（git 2.36.1 で実測）。
 *   GitAuth.env が `GIT_CONFIG_COUNT` を持たない時（認証の要らない先）だけ、ここで環境変数に空の `credential.helper` を足す。
 * - repo/ は自分で作った時だけ消す（既に在った repo/ には触らない）。
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";
import { BARE_DIR, MAIN_WORKTREE, REPO_DIR, RepoError, type GitAuth, type RepoLayout } from "./contract.js";

/** repo/.git の中身。 */
const GIT_FILE = `gitdir: ./${BARE_DIR}\n`;
/** 空の最初の commit の作者（その commit の時だけ使う）。 */
const INITIAL_IDENT = { name: "bantou", email: "bantou@localhost" };
const INITIAL_MESSAGE = "initial commit";
const LOCAL_BRANCH = "main";
const FETCH_REFSPEC = "+refs/heads/*:refs/remotes/origin/*";
/** 親の process から引き継ぐと、別のリポジトリを触ってしまう環境変数。 */
const INHERITED_GIT_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"];

export interface RepoLayoutOptions {
  /** git の実行 file（省略 = PATH の git）。 */
  git?: string;
  /** git 1 回の上限（ms。省略 = 無し）。 */
  timeoutMs?: number;
}

/** 秘密の値（GitAuth.env の値）を文から消す。 */
const redact = (text: string, secrets: readonly string[]): string => secrets.reduce((t, s) => (s.length >= 4 ? t.split(s).join("***") : t), text);

/** RepoLayout に、置き場の手入れ（契約の外。center の中だけで使う）を足した物。 */
export interface RepoLayoutTools extends RepoLayout {
  /** 置き場の bare に remote が付いているか（調べられなければ false）。 */
  hasRemote(projectPath: string): Promise<boolean>;
  /**
   * プロジェクトのパスを oldProjectPath から projectPath へ移した（rename した）後に、作業ツリーの繋ぎを直す。
   * git の作業ツリーは絶対 path で繋がるので、移すと切れる。repo/ の下の作業ツリー全部と、外に切った作業ツリーの向きを直し、
   * repo/ の下の作業ツリーが git として読める事を確かめる。直せなければ RepoError("failed")。
   */
  repairMoved(projectPath: string, oldProjectPath: string): Promise<void>;
}

export function createRepoLayout(opts: RepoLayoutOptions = {}): RepoLayoutTools {
  const gitBin = opts.git ?? "git";

  /** git を 1 回走らせて stdout を返す。失敗は RepoError（git が起こせない = git_unavailable、他 = failed）。 */
  const git = (cwd: string | undefined, args: string[], extraEnv: Record<string, string> = {}): Promise<string> =>
    new Promise((ok, ng) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const k of INHERITED_GIT_ENV) delete env[k];
      env.GIT_TERMINAL_PROMPT = "0";
      Object.assign(env, extraEnv);
      const secrets = Object.values(extraEnv);
      const child = execFile(gitBin, args, { ...(cwd !== undefined ? { cwd } : {}), env, maxBuffer: 16 * 1024 * 1024, ...(opts.timeoutMs ? { timeout: opts.timeoutMs } : {}) }, (err, stdout, stderr) => {
        if (!err) return ok(String(stdout));
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "EACCES") return ng(new RepoError("git_unavailable", `git を起こせない: ${gitBin}`));
        const detail = redact(String(stderr).trim() || err.message, secrets);
        ng(new RepoError("failed", `git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""} に失敗: ${detail}`));
      });
      // 入力は渡さない（閉じる。入力を待つ git を止めない）
      child.stdin?.end();
    });

  /** git が使えるか（無い・起こせない・答えが git の版でない = git_unavailable）。 */
  const ensureGit = async (): Promise<void> => {
    let out: string;
    try {
      // cwd は渡さない（プロジェクトのパスが無い時を「git が無い」と取り違えない）
      out = await git(undefined, ["--version"]);
    } catch (e) {
      throw e instanceof RepoError && e.code === "git_unavailable" ? e : new RepoError("git_unavailable", `git が使えない: ${gitBin}`);
    }
    if (!/^git version \d+\./.test(out)) throw new RepoError("git_unavailable", `git が使えない: ${gitBin}`);
  };

  /** repo/ を新しく取る（在れば layout_conflict）。返すのは repo/ の path。 */
  const claim = async (projectPath: string): Promise<string> => {
    const repo = join(projectPath, REPO_DIR);
    try {
      await mkdir(repo);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new RepoError("layout_conflict", `置き場に既に物が在る: ${repo}`);
      throw new RepoError("failed", `置き場を作れない: ${repo} (${code ?? (e as Error).message})`);
    }
    return repo;
  };

  /** 自分で取った repo/ の中に置き場を作る。失敗したら repo/ ごと消して、理由つきで投げる。 */
  const build = async (projectPath: string, fill: (repo: string) => Promise<void>): Promise<void> => {
    await ensureGit();
    const repo = await claim(projectPath);
    try {
      await fill(repo);
    } catch (e) {
      await rm(repo, { recursive: true, force: true }).catch(() => undefined);
      throw e instanceof RepoError ? e : new RepoError("failed", `置き場を作れない: ${repo} (${(e as Error).message})`);
    }
  };

  const bare = (...args: string[]): string[] => [`--git-dir=${BARE_DIR}`, ...args];

  /** main に空の最初の commit を作る（空の tree を commit-tree で。HEAD も main に向ける）。 */
  const emptyInitialCommit = async (repo: string): Promise<void> => {
    await git(repo, bare("symbolic-ref", "HEAD", `refs/heads/${LOCAL_BRANCH}`));
    const tree = (await git(repo, bare("hash-object", "-t", "tree", "-w", "--stdin"))).trim();
    const commit = (
      await git(repo, bare("commit-tree", tree, "-m", INITIAL_MESSAGE), {
        GIT_AUTHOR_NAME: INITIAL_IDENT.name,
        GIT_AUTHOR_EMAIL: INITIAL_IDENT.email,
        GIT_COMMITTER_NAME: INITIAL_IDENT.name,
        GIT_COMMITTER_EMAIL: INITIAL_IDENT.email,
      })
    ).trim();
    await git(repo, bare("update-ref", `refs/heads/${LOCAL_BRANCH}`, commit));
  };

  /** repo/.git（file）を書き、branch の作業ツリーを repo/main に置く。 */
  const placeMain = async (repo: string, branch: string): Promise<void> => {
    await writeFile(join(repo, ".git"), GIT_FILE);
    await git(repo, bare("worktree", "add", MAIN_WORKTREE, branch));
  };

  return {
    // 版 1 の形: .bare が bare のリポジトリ、.git が `gitdir: ./.bare` の file、main/ が作業ツリー（.git の file を持ち、bare の側に登録が在り、git として読める）
    exists: async (projectPath) => {
      const repo = join(projectPath, REPO_DIR);
      try {
        if (!(await stat(join(repo, BARE_DIR))).isDirectory()) return false;
        if (!(await stat(join(repo, MAIN_WORKTREE))).isDirectory()) return false;
        if (!(await stat(join(repo, ".git"))).isFile()) return false;
        if ((await readFile(join(repo, ".git"), "utf8")).trim() !== GIT_FILE.trim()) return false;
        if (!(await stat(join(repo, MAIN_WORKTREE, ".git"))).isFile()) return false;
        if (!(await stat(join(repo, BARE_DIR, "worktrees", MAIN_WORKTREE))).isDirectory()) return false;
        if ((await git(repo, bare("rev-parse", "--is-bare-repository"))).trim() !== "true") return false;
        // 繋ぎが切れた作業ツリー（置き場を手で移した後など）は版 1 の形と見ない
        return (await git(join(repo, MAIN_WORKTREE), ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
      } catch {
        return false;
      }
    },

    hasRemote: async (projectPath) => {
      try {
        return (await git(join(projectPath, REPO_DIR), bare("remote"))).trim() !== "";
      } catch {
        return false;
      }
    },

    repairMoved: async (projectPath, oldProjectPath) => {
      const repo = join(projectPath, REPO_DIR);
      const oldRepo = join(oldProjectPath, REPO_DIR);
      try {
        // bare の側の登録（.bare/worktrees/<id>/gitdir = 作業ツリーの .git の絶対 path）から、repo/ と一緒に移った作業ツリーの今の場所を出す
        const ids = await readdir(join(repo, BARE_DIR, "worktrees")).catch(() => [] as string[]);
        const moved: string[] = [];
        for (const id of ids) {
          const was = dirname((await readFile(join(repo, BARE_DIR, "worktrees", id, "gitdir"), "utf8")).trim());
          const rel = relative(oldRepo, was);
          if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) moved.push(join(repo, rel));
        }
        // path を渡した物は両方の向きを直す。渡さない物（repo/ の外に切った作業ツリー）は、作業ツリーの側の向きだけ直る
        await git(repo, bare("worktree", "repair", ...moved));
        for (const wt of moved) await git(wt, ["rev-parse", "--git-dir"]);
      } catch (e) {
        throw e instanceof RepoError ? e : new RepoError("failed", `作業ツリーの繋ぎを直せない: ${repo} (${(e as Error).message})`);
      }
    },

    initLocal: (projectPath) =>
      build(projectPath, async (repo) => {
        await git(repo, ["init", "--quiet", "--bare", BARE_DIR]);
        await emptyInitialCommit(repo);
        await placeMain(repo, LOCAL_BRANCH);
      }),

    cloneInto: async (projectPath, auth: GitAuth) => {
      try {
        await build(projectPath, async (repo) => {
          // host の credential helper を外す（上の「決め」）。認証は auth.env だけ
          const env = auth.env.GIT_CONFIG_COUNT === undefined ? { ...auth.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "" } : auth.env;
          await git(repo, ["clone", "--quiet", "--bare", auth.url, BARE_DIR], env);
          // bare の clone は remote 追跡の refspec を持たないので足す。remote の URL は auth.url（秘密の値を含まない）のまま
          await git(repo, bare("config", "remote.origin.url", auth.url));
          await git(repo, bare("config", "remote.origin.fetch", FETCH_REFSPEC));
          await git(repo, bare("fetch", "--quiet", "origin"), env);
          const heads = (await git(repo, bare("for-each-ref", "--format=%(refname)", "refs/heads"))).split("\n").filter(Boolean);
          if (heads.length === 0) {
            // 空のリポジトリ: main に空の最初の commit を作る
            await emptyInitialCommit(repo);
            await placeMain(repo, LOCAL_BRANCH);
            return;
          }
          // 先の既定のブランチ（clone が HEAD に写した物）
          const head = (await git(repo, bare("symbolic-ref", "--quiet", "HEAD")).catch(() => "")).trim();
          if (!heads.includes(head)) throw new RepoError("failed", "取得した先の既定のブランチが分からない");
          await placeMain(repo, head.slice("refs/heads/".length));
        });
      } finally {
        await auth.dispose().catch(() => undefined);
      }
    },

    publishTo: async () => {
      throw new RepoError("failed", "ローカル git から新規のリモートへの付け替えは、まだ実装していない（#227）");
    },
  };
}
