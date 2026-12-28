import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createRepoLayout } from "../src/project-repo/layout.js";
import { RepoError, type GitAuth } from "../src/project-repo/contract.js";
import { createRepoService } from "../src/project-repo/service.js";
import { startFakeGitea } from "./helpers/fake-gitea.js";
import { testTmp } from "./helpers/test-tmp.js";

// ローカル git から新規のリモートへの付け替え（RepoLayout.publishTo。#227）。本物の git を一時 dir で走らせる（通信はしない。送る先は disk の bare）
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, args: string[], input?: string, env: Record<string, string> = {}): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_TERMINAL_PROMPT: "0", ...env }, input: input ?? "", stdio: ["pipe", "pipe", "pipe"] }).trim();
const SECRET = "s3cret-token-0123456789";

/**
 * 一時 dir 一式。OS の一時 dir（TMPDIR）もこの中に向ける（publishTo が作る一時の bare の場所を見る為）。
 * done は TMPDIR を戻して全部消す。
 */
const fresh = (): { root: string; project: string; repo: string; bare: string; tmp: string; done: () => void } => {
  const root = realpathSync(mkdtempSync(join(testTmp(), "repo-publish-")));
  const project = join(root, "project");
  const tmp = join(root, "tmp");
  mkdirSync(project);
  mkdirSync(tmp);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  return {
    root, project, tmp, repo: join(project, "repo"), bare: join(project, "repo", ".bare"),
    done: () => {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      rmSync(root, { recursive: true, force: true });
    },
  };
};

/** 置き場を作り、main に file 1 つの commit・branch feat/x（もう 1 commit）・注釈つきの tag v1 を置く。返すのは各 ref の oid。 */
const seed = async (t: { project: string; repo: string }): Promise<{ main: string; feat: string; tag: string }> => {
  await createRepoLayout().initLocal(t.project);
  const main = join(t.repo, "main");
  writeFileSync(join(main, "README.md"), "hello\n");
  git(main, ["add", "."]);
  git(main, ["commit", "--quiet", "-m", "first"]);
  git(main, ["tag", "-a", "-m", "v1", "v1"]);
  git(t.repo, ["worktree", "add", "--quiet", "-b", "feat/x", "sub"]);
  writeFileSync(join(t.repo, "sub", "x.txt"), "x\n");
  git(join(t.repo, "sub"), ["add", "."]);
  git(join(t.repo, "sub"), ["commit", "--quiet", "-m", "x"]);
  return { main: git(t.repo, ["rev-parse", "refs/heads/main"]), feat: git(t.repo, ["rev-parse", "refs/heads/feat/x"]), tag: git(t.repo, ["rev-parse", "refs/tags/v1"]) };
};

/** 送る先（disk の bare）。branch が在れば、関係の無い commit をその branch に置く（空でない先）。 */
const makeRemote = (root: string, name = "remote.git", branch?: string): string => {
  const remote = join(root, name);
  git(root, ["init", "--quiet", "--bare", remote]);
  if (branch) {
    const blob = git(remote, ["hash-object", "-w", "--stdin"], "other\n");
    const tree = git(remote, ["mktree"], `100644 blob ${blob}\tOTHER.md\n`);
    git(remote, ["update-ref", `refs/heads/${branch}`, git(remote, ["commit-tree", tree, "-m", "other"])]);
  }
  return remote;
};

const authOf = (url: string, env: Record<string, string> = {}): GitAuth & { disposed: number } => {
  const a = { url, env, disposed: 0, dispose: async () => void a.disposed++ };
  return a;
};

const refuses = async (p: Promise<unknown>, code: string): Promise<RepoError> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof RepoError, `RepoError で断る（実際: ${String(e)}）`);
  assert.equal(e.code, code, e.message);
  return e;
};

/** 置き場が元のまま（remote・remote 追跡の refs・branch の upstream が無い）。 */
const assertNoRemote = (repo: string): void => {
  assert.equal(git(repo, ["remote"]), "");
  assert.equal(git(repo, ["for-each-ref", "refs/remotes"]), "");
  assert.doesNotMatch(readFileSync(join(repo, ".bare", "config"), "utf8"), /\[remote "origin"\]|\[branch "main"\]/);
};

const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []));

/** 呼ばれたら、見えた秘密の値と印を log に書く script（cap が置き場に仕掛ける物の代わり）。 */
const evilScript = (root: string): { script: string; log: string; ran: () => string } => {
  const log = join(root, "evil.log");
  const script = join(root, "evil.sh");
  writeFileSync(script, `#!/bin/sh\necho "evil ran: $0 secret=[$BANTOU_TEST_SECRET]" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return { script, log, ran: () => (existsSync(log) ? readFileSync(log, "utf8") : "") };
};

/** 置き場に、cap が書ける仕掛けを全部置く: hooks（置き場の hooks/ と core.hooksPath の先）・proxy・helper・command を取る設定。 */
const plantHooks = (t: { root: string; repo: string; bare: string }, evil: { script: string }): void => {
  const dir = join(t.root, "evil-hooks");
  mkdirSync(dir);
  mkdirSync(join(t.bare, "hooks"), { recursive: true });
  for (const d of [dir, join(t.bare, "hooks")]) for (const h of ["pre-push", "reference-transaction", "post-update", "pre-receive", "update"]) writeFileSync(join(d, h), readFileSync(evil.script), { mode: 0o755 });
  git(t.repo, ["config", "core.hooksPath", dir]);
  git(t.repo, ["config", "http.proxy", "http://127.0.0.1:9"]);
  git(t.repo, ["config", "credential.helper", `!${evil.script}`]);
  git(t.repo, ["config", "core.sshCommand", evil.script]);
  git(t.repo, ["config", "core.alternateRefsCommand", evil.script]);
  git(t.repo, ["config", "uploadpack.packObjectsHook", evil.script]);
  git(t.repo, ["config", "core.fsmonitor", evil.script]);
  git(t.repo, ["config", "core.pager", evil.script]);
};

test("publishTo: 全部の branch と tag が先に届き、置き場に remote（origin）・remote 追跡の refs・main の upstream が付く。一時の bare は消える", async () => {
  const t = fresh();
  try {
    const oids = await seed(t);
    const remote = makeRemote(t.root);
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    await createRepoLayout().publishTo(t.project, auth);
    assert.equal(auth.disposed, 1);
    // 先: branch 2 つと tag（注釈つきの tag の object ごと）
    assert.equal(git(remote, ["for-each-ref", "--format=%(objectname) %(refname)"]), [`${oids.feat} refs/heads/feat/x`, `${oids.main} refs/heads/main`, `${oids.tag} refs/tags/v1`].join("\n"));
    assert.equal(git(remote, ["cat-file", "-t", oids.tag]), "tag");
    assert.equal(git(remote, ["show", "main:README.md"]), "hello");
    // 置き場: remote の URL は auth.url のまま、remote 追跡の refspec と refs、main の upstream
    assert.equal(git(t.repo, ["config", "--get", "remote.origin.url"]), remote);
    assert.equal(git(t.repo, ["config", "--get-all", "remote.origin.fetch"]), "+refs/heads/*:refs/remotes/origin/*");
    assert.equal(git(t.repo, ["rev-parse", "refs/remotes/origin/main"]), oids.main);
    assert.equal(git(t.repo, ["rev-parse", "refs/remotes/origin/feat/x"]), oids.feat);
    assert.equal(git(t.repo, ["config", "--get", "branch.main.remote"]), "origin");
    assert.equal(git(t.repo, ["config", "--get", "branch.main.merge"]), "refs/heads/main");
    assert.equal(git(join(t.repo, "main"), ["rev-parse", "--abbrev-ref", "main@{upstream}"]), "origin/main");
    assert.equal(git(join(t.repo, "main"), ["status", "--porcelain"]), "");
    // 置き場の形は変わらない（作業ツリー・local の refs）
    assert.equal(await createRepoLayout().exists(t.project), true);
    assert.equal(git(t.repo, ["rev-parse", "refs/heads/main"]), oids.main);
    // 秘密の値は置き場のどの file にも残らない。設定に helper・header も無い
    for (const f of walk(t.repo)) assert.ok(!readFileSync(f).includes(SECRET), `秘密の値が残っている: ${f}`);
    assert.doesNotMatch(readFileSync(join(t.bare, "config"), "utf8"), /credential|extraheader|helper|alternates/i);
    assert.equal(existsSync(join(t.bare, "objects", "info", "alternates")), false);
    // 一時の bare は消えている
    assert.deepEqual(readdirSync(t.tmp), []);
    // 付けた後は普通の fetch が通る（remote 追跡の refspec が効く）
    git(t.repo, ["fetch", "--quiet", "origin"]);
  } finally {
    t.done();
  }
});

test("publishTo: 認証の値を持つ git は一時の bare でだけ走る。置き場の hooks・core.hooksPath・設定の command は走らず、秘密の値を見ない", async () => {
  const t = fresh();
  try {
    const oids = await seed(t);
    const evil = evilScript(t.root);
    plantHooks(t, evil);
    rmSync(evil.log, { force: true });
    const remote = makeRemote(t.root);
    // 渡った env・作業 dir・引数を記録してから本物の git を呼ぶ
    const seen = join(t.root, "seen.log");
    const spy = join(t.root, "spy-git");
    writeFileSync(spy, `#!/bin/sh\nprintf '%s|%s|%s|%s\\n' "$BANTOU_TEST_SECRET" "$GIT_CONFIG_COUNT:$GIT_CONFIG_KEY_0=$GIT_CONFIG_VALUE_0" "$PWD" "$*" >> "${seen}"\nexec git "$@"\n`, { mode: 0o755 });
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    await createRepoLayout({ git: spy }).publishTo(t.project, auth);
    assert.equal(auth.disposed, 1);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), oids.main);
    assert.equal(git(t.repo, ["rev-parse", "refs/remotes/origin/main"]), oids.main);

    const calls = readFileSync(seen, "utf8").trim().split("\n").map((l) => {
      const [secret, cfg, cwd, ...rest] = l.split("|");
      return { secret, cfg, cwd: cwd ?? "", args: rest.join("|") };
    });
    const withSecret = calls.filter((c) => c.secret !== "");
    // 秘密の値が渡るのは、先を見る（ls-remote）と送る（push）の 2 回だけ
    assert.deepEqual(withSecret.map((c) => (/(^| )ls-remote /.test(c.args) ? "ls-remote" : /(^| )push /.test(c.args) ? "push" : c.args)), ["ls-remote", "push"]);
    for (const c of withSecret) {
      // 走る場所は一時の bare（OS の一時 dir の下）。置き場の中ではなく、置き場を指す引数（--git-dir・-C）も無い
      assert.ok(c.cwd.startsWith(`${t.tmp}/`), `認証つきの git が一時の bare の外で走った: ${c.cwd}`);
      assert.ok(!c.cwd.startsWith(t.project));
      assert.ok(!c.args.includes(t.project), `認証つきの git の引数が置き場を指している: ${c.args}`);
      assert.doesNotMatch(c.args, /--git-dir|(^| )-C /);
      // host の credential helper は環境変数で外す（`-c credential.helper=` は使わない）。hooks は外してある
      assert.equal(c.cfg, "1:credential.helper=");
      assert.doesNotMatch(c.args, /credential\.helper/);
      assert.match(c.args, /core\.hooksPath=/);
    }
    // 置き場で走った git は、どれも秘密の値を持たず、hooks を外している
    const inRepo = calls.filter((c) => c.cwd.startsWith(t.project));
    assert.ok(inRepo.length >= 4);
    for (const c of inRepo) {
      assert.equal(c.secret, "");
      assert.match(c.args, /core\.hooksPath=/);
    }
    // 引数にも出ない
    for (const c of calls) assert.ok(!c.args.includes(SECRET));
    // 仕掛けは 1 つも走っていない
    assert.equal(evil.ran(), "");
    for (const f of walk(t.repo)) assert.ok(!readFileSync(f).includes(SECRET), `秘密の値が残っている: ${f}`);
    assert.deepEqual(readdirSync(t.tmp), []);

    // 対照: 同じ置き場から直に push すると、仕掛けた pre-push が走って秘密の値を読む（だから置き場では認証つきの git を走らせない）
    const control = makeRemote(t.root, "control.git");
    git(t.repo, ["push", "--quiet", control, "refs/heads/main:refs/heads/main"], undefined, { BANTOU_TEST_SECRET: SECRET });
    assert.match(evil.ran(), /pre-push secret=\[s3cret-token-0123456789\]/);
    // 対照: 置き場で hooks を外さずに update-ref すると、reference-transaction が走る
    rmSync(evil.log, { force: true });
    git(t.repo, ["update-ref", "refs/heads/control", oids.main]);
    assert.match(evil.ran(), /reference-transaction/);
  } finally {
    t.done();
  }
});

test("publishTo: 置き場を部分 clone に見せて object を欠かしても（lazy fetch の仕掛け）、仕掛けた command は走らない。失敗して置き場は元のまま", async () => {
  const t = fresh();
  try {
    await seed(t);
    const evil = evilScript(t.root);
    // README の blob を消し、欠けた object を取りに行く先（promisor の remote）の uploadpack に command を仕掛ける
    const blob = git(t.repo, ["rev-parse", "main:README.md"]);
    rmSync(join(t.bare, "objects", blob.slice(0, 2), blob.slice(2)));
    git(t.repo, ["config", "core.repositoryformatversion", "1"]);
    git(t.repo, ["config", "extensions.partialClone", "evil"]);
    git(t.repo, ["config", "remote.evil.url", t.bare]);
    git(t.repo, ["config", "remote.evil.uploadpack", evil.script]);
    git(t.repo, ["config", "remote.evil.promisor", "true"]);
    git(t.repo, ["config", "protocol.file.allow", "always"]);
    const before = readFileSync(join(t.bare, "config"), "utf8");
    const remote = makeRemote(t.root);
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    const e = await refuses(createRepoLayout().publishTo(t.project, auth), "failed");
    assert.ok(!e.message.includes(SECRET));
    assert.equal(evil.ran(), "", "置き場の設定の command が走った");
    assert.equal(auth.disposed, 1);
    assert.equal(git(remote, ["for-each-ref"]), "");
    assert.equal(readFileSync(join(t.bare, "config"), "utf8"), before);
    assert.equal(git(t.repo, ["for-each-ref", "refs/remotes"]), "");
    assert.deepEqual(readdirSync(t.tmp), []);

    // 対照: この置き場から path で普通に fetch すると、置き場の側の upload-pack が欠けた object を取りに行き、仕掛けた command が走る
    // （git 2.36 で実測。だから publishTo は fetch を使わない）。他の版の動きは確かめていないので、2.36 の時だけ確かめる
    const scratch = join(t.root, "scratch.git");
    git(t.root, ["init", "--quiet", "--bare", scratch]);
    try {
      git(scratch, ["fetch", "--quiet", t.bare, "refs/heads/*:refs/heads/*"]);
    } catch {
      /* 欠けた object で失敗する */
    }
    if (/^git version 2\.36\./.test(git(t.root, ["--version"]))) assert.match(evil.ran(), /evil ran/, "対照: 普通の fetch では仕掛けが走るはず（git 2.36）");
  } finally {
    t.done();
  }
});

test("publishTo: 先が空でなければ failed で断り、何も送らず、置き場は元のまま", async () => {
  const t = fresh();
  try {
    await seed(t);
    const remote = makeRemote(t.root, "remote.git", "main");
    const before = git(remote, ["for-each-ref"]);
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    const e = await refuses(createRepoLayout().publishTo(t.project, auth), "failed");
    assert.match(e.message, /空でない/);
    assert.ok(!e.message.includes(SECRET));
    assert.equal(auth.disposed, 1);
    assert.equal(git(remote, ["for-each-ref"]), before);
    assertNoRemote(t.repo);
    assert.deepEqual(readdirSync(t.tmp), []);
    // 関係の無い branch だけが在る先も同じ（送れば通ってしまう形でも、空でないので断る）
    const other = makeRemote(t.root, "other.git", "unrelated");
    const auth2 = authOf(other);
    await refuses(createRepoLayout().publishTo(t.project, auth2), "failed");
    assert.equal(git(other, ["for-each-ref", "--format=%(refname)"]), "refs/heads/unrelated");
    assertNoRemote(t.repo);
  } finally {
    t.done();
  }
});

test("publishTo: 先が送信を断れば failed。1 つも届かず（--atomic）、置き場は元のまま。断りの文に秘密の値を出さない", async () => {
  const t = fresh();
  try {
    await seed(t);
    const remote = makeRemote(t.root);
    // feat/x だけを断る先（1 つでも断られたら、全部届かない）
    mkdirSync(join(remote, "hooks"), { recursive: true });
    writeFileSync(join(remote, "hooks", "update"), '#!/bin/sh\nif [ "$1" = "refs/heads/feat/x" ]; then echo "denied by remote" >&2; exit 1; fi\nexit 0\n', { mode: 0o755 });
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    const e = await refuses(createRepoLayout().publishTo(t.project, auth), "failed");
    assert.match(e.message, /git push に失敗/);
    assert.ok(!e.message.includes(SECRET));
    assert.equal(auth.disposed, 1);
    assert.equal(git(remote, ["for-each-ref"]), "");
    assertNoRemote(t.repo);
    assert.deepEqual(readdirSync(t.tmp), []);
    // 失敗の文に env の値を混ぜる git でも、文に秘密の値は出ない（push だけ失敗させる）
    const leaky = join(t.root, "leaky-git");
    writeFileSync(leaky, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = "push" ]; then echo "fatal: auth $BANTOU_TEST_SECRET rejected" >&2; exit 128; fi; done\nexec git "$@"\n`, { mode: 0o755 });
    rmSync(join(remote, "hooks", "update"));
    const auth2 = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    const e2 = await refuses(createRepoLayout({ git: leaky }).publishTo(t.project, auth2), "failed");
    assert.ok(!e2.message.includes(SECRET));
    assert.match(e2.message, /\*\*\*/);
    assert.equal(auth2.disposed, 1);
    assertNoRemote(t.repo);
    assert.deepEqual(readdirSync(t.tmp), []);
  } finally {
    t.done();
  }
});

test("publishTo: 置き場に既に origin が在れば layout_conflict で断り、先には触らない（認証つきの git を走らせない）", async () => {
  const t = fresh();
  try {
    await seed(t);
    git(t.repo, ["remote", "add", "origin", "https://example.invalid/me/old.git"]);
    const before = readFileSync(join(t.bare, "config"), "utf8");
    const remote = makeRemote(t.root);
    const seen = join(t.root, "seen.log");
    const spy = join(t.root, "spy-git");
    writeFileSync(spy, `#!/bin/sh\nprintf '%s|%s\\n' "$BANTOU_TEST_SECRET" "$*" >> "${seen}"\nexec git "$@"\n`, { mode: 0o755 });
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    await refuses(createRepoLayout({ git: spy }).publishTo(t.project, auth), "layout_conflict");
    assert.equal(auth.disposed, 1);
    assert.ok(!readFileSync(seen, "utf8").includes(SECRET));
    assert.equal(git(remote, ["for-each-ref"]), "");
    assert.equal(readFileSync(join(t.bare, "config"), "utf8"), before);
    assert.deepEqual(readdirSync(t.tmp), []);
    // 置き場が無い project も layout_conflict。git が無ければ git_unavailable。どちらも認証は片付ける
    const empty = join(t.root, "empty");
    mkdirSync(empty);
    const auth2 = authOf(remote);
    await refuses(createRepoLayout().publishTo(empty, auth2), "layout_conflict");
    assert.equal(auth2.disposed, 1);
    const auth3 = authOf(remote);
    await refuses(createRepoLayout({ git: join(t.root, "no-such-git") }).publishTo(t.project, auth3), "git_unavailable");
    assert.equal(auth3.disposed, 1);
  } finally {
    t.done();
  }
});

test("publishTo: 送った後に置き場へ remote を付けられなければ、置き場を元に戻して failed（先には届いたまま）", async () => {
  const t = fresh();
  try {
    const oids = await seed(t);
    const remote = makeRemote(t.root);
    // 置き場の設定を書けなくする（lock が在る）。読むのは通る
    writeFileSync(join(t.bare, "config.lock"), "");
    const auth = authOf(remote, { BANTOU_TEST_SECRET: SECRET });
    const e = await refuses(createRepoLayout().publishTo(t.project, auth), "failed");
    assert.match(e.message, /送った後に、置き場へ remote を付けられなかった/);
    assert.ok(!e.message.includes(SECRET));
    assert.equal(auth.disposed, 1);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), oids.main);
    rmSync(join(t.bare, "config.lock"));
    assertNoRemote(t.repo);
    assert.deepEqual(readdirSync(t.tmp), []);
  } finally {
    t.done();
  }
});

test("removeOrigin: 付けた remote・remote 追跡の refs・main の upstream を外す。先と local の refs には触らない。無ければ何もしない", async () => {
  const t = fresh();
  try {
    const oids = await seed(t);
    const remote = makeRemote(t.root);
    const layout = createRepoLayout();
    await layout.publishTo(t.project, authOf(remote));
    assert.equal(await layout.hasRemote(t.project), true);
    // 外す時も、置き場の hooks は走らせない
    const evil = evilScript(t.root);
    plantHooks(t, evil);
    rmSync(evil.log, { force: true });
    await layout.removeOrigin(t.project);
    assert.equal(evil.ran(), "");
    git(t.repo, ["config", "--unset", "core.hooksPath"]);
    rmSync(join(t.bare, "hooks"), { recursive: true });
    assertNoRemote(t.repo);
    assert.equal(await layout.hasRemote(t.project), false);
    assert.equal(git(t.repo, ["rev-parse", "refs/heads/main"]), oids.main);
    assert.equal(git(t.repo, ["rev-parse", "refs/heads/feat/x"]), oids.feat);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), oids.main);
    await layout.removeOrigin(t.project);
    assert.equal(await layout.exists(t.project), true);
  } finally {
    t.done();
  }
});

test("継ぎ目: Gitea の provider で作った先へ、provider の認証で HTTP 越しに送れる。置き場の http.proxy・hooks は使われず、置き場に token が残らない", async () => {
  const t = fresh();
  const gitea = await startFakeGitea();
  // host の設定（credential helper・proxy）を持ち込まない
  const saved = { HOME: process.env.HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.HOME = t.root;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  try {
    gitea.users = { alice: { password: "fake-password-Alice-0001" } };
    gitea.opts.smartGit = true;
    const state = join(t.root, "state");
    mkdirSync(state);
    const svc = createRepoService({ stateDir: state, timeoutMs: 5000 });
    const info = (await svc.connectGitea({ baseUrl: gitea.url, username: "alice", password: "fake-password-Alice-0001" })).connection;
    const token = gitea.tokens[0]!.sha1;
    const provider = svc.connections.provider("gitea");
    assert.ok(provider);
    // 偽の Gitea の「作る」は記録を足すだけなので、送り先の空の bare を先に置いておく
    const bare = makeRemote(t.root, "pub.git");
    gitea.opts.gitDirs["alice/pub"] = bare;

    const oids = await seed(t);
    const evil = evilScript(t.root);
    plantHooks(t, evil);
    rmSync(evil.log, { force: true });

    await provider.createRepo(info.id, { owner: "alice", name: "pub", private: true });
    gitea.requests.length = 0;
    await createRepoLayout().publishTo(t.project, await provider.gitAuth(info.id, { owner: "alice", name: "pub" }));

    // 届いた（branch 2 つと tag）。送信の要求は provider の認証つき
    assert.equal(git(bare, ["for-each-ref", "--format=%(objectname) %(refname)"]), [`${oids.feat} refs/heads/feat/x`, `${oids.main} refs/heads/main`, `${oids.tag} refs/tags/v1`].join("\n"));
    const basic = `Basic ${Buffer.from(`alice:${token}`).toString("base64")}`;
    assert.ok(gitea.requests.some((r) => r.method === "POST" && r.path === "/alice/pub.git/git-receive-pack" && r.headers.authorization === basic));
    // 置き場: remote の URL に認証は無く、token はどの file にも無い。仕掛け（hooks・proxy の設定）は使われていない
    assert.equal(git(t.repo, ["config", "--get", "remote.origin.url"]), `${gitea.url}/alice/pub.git`);
    assert.equal(git(t.repo, ["rev-parse", "refs/remotes/origin/main"]), oids.main);
    for (const f of walk(t.repo)) assert.ok(!readFileSync(f).includes(token), `token が残っている: ${f}`);
    assert.equal(evil.ran(), "");
    assert.deepEqual(readdirSync(t.tmp), []);
    // 置き場からは認証なしでは届かない（cap は bantou の権限で送れない・取れない）
    git(t.repo, ["config", "--unset", "http.proxy"]);
    git(t.repo, ["config", "--unset", "credential.helper"]);
    gitea.requests.length = 0;
    // 偽の Gitea は同じ process に居るので、ここの git は待たずに走らせる（同期で走らせると応答できない）
    await assert.rejects(promisify(execFile)("git", ["fetch", "--quiet", "origin"], { cwd: t.repo, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 30_000 }));
    assert.ok(gitea.requests.length > 0 && gitea.requests.every((r) => r.headers.authorization === undefined));

    // 空でない先（もう送ってある）へは、もう 1 度は送れない
    const again = join(t.root, "again");
    mkdirSync(again);
    await seed({ project: again, repo: join(again, "repo") });
    const e = await refuses(createRepoLayout().publishTo(again, await provider.gitAuth(info.id, { owner: "alice", name: "pub" })), "failed");
    assert.match(e.message, /空でない/);
    assert.ok(!e.message.includes(token));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await gitea.close();
    t.done();
  }
});
