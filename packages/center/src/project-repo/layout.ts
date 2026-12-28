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
 *
 * 付け替え（publishTo。#227）の決め:
 * - 認証（GitAuth.env）を持つ git は、置き場（repo/）の中では 1 度も走らせない。置き場の hooks・設定は cap が書ける
 *   （`hooks/pre-push`・`core.hooksPath`・`http.proxy` など）ので、そこで走らせると token を読まれる。
 *   送るのは、OS の一時 dir に作る center の物の bare（mode 0700 の dir の中。template 無し = hooks 無し）から。
 * - 一時の bare へ中身を移すのに `git fetch <置き場の path>` を使わない。fetch は置き場の側で upload-pack を走らせ、upload-pack は置き場の設定を読む。
 *   git 2.36.1 で実測: 置き場に `extensions.partialClone` と `remote.<名前>.uploadpack` を書き、object を 1 つ欠かすと、
 *   upload-pack の中の pack-objects が欠けた object を取りに行き（lazy fetch）、`remote.<名前>.uploadpack` の command が center の権限で走る
 *   （新しい git は upload-pack の lazy fetch を止めたはずだが、どの版からかは確かめていない。
 *   `uploadpack.packObjectsHook` は、置き場の設定に書いても走らず、利用者の全体の設定に書くと走る。これも git 2.36.1 で実測）。
 *   代わりに、一時の bare の `objects/info/alternates` を置き場の `objects` に向け、refs は置き場の `for-each-ref` の答えから一時の bare に作る。
 *   こうすると、送る git（認証つき）が置き場から読むのは object の data だけで、置き場の設定・hooks は読まない（走る git は一時の bare の物）。
 * - 置き場で走らせる git（認証なし）は、hooks を外し（`-c core.hooksPath=<null>`。`update-ref` は `reference-transaction` の hook を走らせる。同じく実測。
 *   `git remote remove` は core.hooksPath を読まずに置き場の hooks を走らせるので使わない）、
 *   通信の道を全部閉じる（`GIT_ALLOW_PROTOCOL` に在り得ない名前。欠けた object の lazy fetch で置き場の設定の command が走るのを止める）。
 * - 送る先は空でなければ断る（新規に作った先だけが相手）。送るのは全部の branch と tag（force 無し、`--atomic`）。
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join, relative, isAbsolute } from "node:path";
import { BARE_DIR, MAIN_WORKTREE, REPO_DIR, RepoError, type GitAuth, type RepoLayout } from "./contract.js";

/** repo/.git の中身。 */
const GIT_FILE = `gitdir: ./${BARE_DIR}\n`;
/** 空の最初の commit の作者（その commit の時だけ使う）。 */
const INITIAL_IDENT = { name: "bantou", email: "bantou@localhost" };
const INITIAL_MESSAGE = "initial commit";
const LOCAL_BRANCH = "main";
const FETCH_REFSPEC = "+refs/heads/*:refs/remotes/origin/*";
const ORIGIN = "origin";
/** 付け替えで送る物（全部の branch と tag。force 無し）。 */
const PUSH_REFSPECS = ["refs/heads/*:refs/heads/*", "refs/tags/*:refs/tags/*"];
/** hooks を走らせない（置き場の hooks・core.hooksPath は cap が書ける）。command line の設定は repo の設定に勝つ。 */
const NO_HOOKS = ["-c", `core.hooksPath=${devNull}`];
/** 置き場で走らせる git の通信の道を全部閉じる（在り得ない名前だけを許す。設定の protocol.*.allow より強い）。 */
const NO_TRANSPORT = { GIT_ALLOW_PROTOCOL: "bantou-none" };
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
   * 付け替え（publishTo）が付けた remote（origin）を外す: 設定の remote.origin・remote 追跡の refs・branch の upstream。送った先には触らない。
   * 記録を保存できなかった時に、記録（ローカル git）と置き場を揃える為に使う。外せなければ RepoError("failed")。
   */
  removeOrigin(projectPath: string): Promise<void>;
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
  const git = (cwd: string | undefined, args: string[], extraEnv: Record<string, string> = {}, input?: string): Promise<string> =>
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
      // 入力は渡した物だけ（無ければ閉じる。入力を待つ git を止めない）
      child.stdin?.end(input ?? "");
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

  /** 置き場で走らせる git（認証なし）: hooks を外し、通信の道を閉じる。 */
  const local = (repo: string, args: string[], input?: string): Promise<string> => git(repo, [`--git-dir=${BARE_DIR}`, ...NO_HOOKS, ...args], NO_TRANSPORT, input);

  const removeOrigin = async (projectPath: string): Promise<void> => {
    const repo = join(projectPath, REPO_DIR);
    if (!(await local(repo, ["remote"])).split("\n").includes(ORIGIN)) return;
    // `git remote remove` は使わない: core.hooksPath を読まず、置き場の hooks/reference-transaction を走らせる（git 2.36.1 で実測）。同じ事を 1 つずつ行う
    const tracking = (await local(repo, ["for-each-ref", "--format=%(refname)", `refs/remotes/${ORIGIN}`])).split("\n").filter(Boolean);
    if (tracking.length > 0) await local(repo, ["update-ref", "--stdin"], tracking.map((r) => `delete ${r}\n`).join(""));
    // upstream が origin の branch（無ければ git は 1 で終わる）
    const upstreams = (await local(repo, ["config", "--get-regexp", "^branch\\..*\\.remote$"]).catch(() => "")).split("\n").filter((l) => l.endsWith(` ${ORIGIN}`));
    for (const l of upstreams) {
      const key = l.slice(0, l.length - ` ${ORIGIN}`.length);
      await local(repo, ["config", "--unset", key]);
      await local(repo, ["config", "--unset", `${key.slice(0, -".remote".length)}.merge`]).catch(() => undefined);
    }
    await local(repo, ["config", "--remove-section", `remote.${ORIGIN}`]);
  };

  return {
    removeOrigin,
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

    publishTo: async (projectPath, auth: GitAuth) => {
      const repo = join(projectPath, REPO_DIR);
      let tmp: string | undefined;
      try {
        await ensureGit();
        if (!(await stat(join(repo, BARE_DIR)).then((s) => s.isDirectory(), () => false))) throw new RepoError("layout_conflict", `リポジトリの置き場が無い: ${repo}`);
        // ローカル git → 新規の先、の向きだけ。既に origin が在る置き場は断る
        if ((await local(repo, ["remote"])).split("\n").includes(ORIGIN)) throw new RepoError("layout_conflict", `置き場に既に remote（${ORIGIN}）が付いている: ${repo}`);
        // 送る物を今の refs から決める（この後に cap が進めた分は送らない。remote 追跡の refs もこの値で作る）
        const refs = (await local(repo, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/tags"]))
          .split("\n")
          .filter(Boolean)
          .map((l) => ({ oid: l.slice(0, l.indexOf(" ")), ref: l.slice(l.indexOf(" ") + 1) }));
        const heads = refs.filter((r) => r.ref.startsWith("refs/heads/"));
        if (heads.length === 0) throw new RepoError("failed", "送るブランチが無い");
        const objects = join(await realpath(join(repo, BARE_DIR)), "objects");
        if (/[\n\r]/.test(objects) || objects.startsWith('"')) throw new RepoError("failed", "置き場の path に使えない文字が在る");

        // center の物の一時の bare（mkdtemp は mode 0700）。template 無し（host の template の hooks も入れない）
        tmp = await mkdtemp(join(tmpdir(), "bantou-publish-"));
        const send = join(tmp, "send.git");
        await git(tmp, ["init", "--quiet", "--bare", "--template=", send]);
        await mkdir(join(send, "objects", "info"), { recursive: true });
        await writeFile(join(send, "objects", "info", "alternates"), `${objects}\n`);
        await git(send, ["update-ref", "--stdin"], {}, refs.map((r) => `create ${r.ref} ${r.oid}\n`).join(""));

        // ここだけ認証つき。cwd は一時の bare（置き場ではない）。host の credential helper は cloneInto と同じ決まりで外す
        const env = auth.env.GIT_CONFIG_COUNT === undefined ? { ...auth.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "" } : auth.env;
        if ((await git(send, [...NO_HOOKS, "ls-remote", auth.url], env)).trim() !== "") throw new RepoError("failed", "送る先のリポジトリが空でない（新規に作った空のリポジトリにだけ送れる）");
        await git(send, [...NO_HOOKS, "push", "--quiet", "--atomic", auth.url, ...PUSH_REFSPECS], env);

        // 置き場に remote を付ける（認証なし・通信なし）。URL は auth.url（秘密の値を含まない）
        try {
          await local(repo, ["config", `remote.${ORIGIN}.url`, auth.url]);
          await local(repo, ["config", `remote.${ORIGIN}.fetch`, FETCH_REFSPEC]);
          await local(repo, ["update-ref", "--stdin"], heads.map((r) => `update refs/remotes/${ORIGIN}/${r.ref.slice("refs/heads/".length)} ${r.oid}\n`).join(""));
          // main の upstream（未設定の時だけ）
          if (heads.some((r) => r.ref === `refs/heads/${LOCAL_BRANCH}`) && !(await local(repo, ["config", "--get-regexp", `^branch\\.${LOCAL_BRANCH}\\.(remote|merge)$`]).catch(() => ""))) {
            await local(repo, ["config", `branch.${LOCAL_BRANCH}.remote`, ORIGIN]);
            await local(repo, ["config", `branch.${LOCAL_BRANCH}.merge`, `refs/heads/${LOCAL_BRANCH}`]);
          }
        } catch (e) {
          // 置き場を元（remote 無し）に戻す。送った先はそのまま残る
          await removeOrigin(projectPath).catch(() => undefined);
          throw new RepoError(e instanceof RepoError ? e.code : "failed", `送った後に、置き場へ remote を付けられなかった（置き場は元に戻した）: ${(e as Error).message}`);
        }
      } catch (e) {
        throw e instanceof RepoError ? e : new RepoError("failed", `付け替えに失敗: ${(e as Error).message}`);
      } finally {
        if (tmp !== undefined) await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
        await auth.dispose().catch(() => undefined);
      }
    },
  };
}
