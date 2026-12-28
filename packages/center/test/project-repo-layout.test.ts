import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRepoLayout } from "../src/project-repo/layout.js";
import { RepoError, type GitAuth } from "../src/project-repo/contract.js";
import { testTmp } from "./helpers/test-tmp.js";

// プロジェクトのリポジトリの置き場（配置の版 1。#224）。本物の git を一時 dir で走らせる（通信はしない。取得の元は disk の bare）
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_TERMINAL_PROMPT: "0" }, input: input ?? "", stdio: ["pipe", "pipe", "pipe"] }).trim();

const fresh = (): { root: string; project: string; repo: string; done: () => void } => {
  const root = mkdtempSync(join(testTmp(), "repo-layout-"));
  const project = join(root, "project");
  mkdirSync(project);
  return { root, project, repo: join(project, "repo"), done: () => rmSync(root, { recursive: true, force: true }) };
};

/** 取得の元（disk の bare）。branch が在れば、file 1 つの commit をその branch に置いて既定のブランチにする。無ければ空。 */
const makeRemote = (root: string, branch?: string): string => {
  const remote = join(root, "remote.git");
  git(root, ["init", "--quiet", "--bare", remote]);
  if (branch) {
    const blob = git(remote, ["hash-object", "-w", "--stdin"], "hello\n");
    const tree = git(remote, ["mktree"], `100644 blob ${blob}\tREADME.md\n`);
    const commit = git(remote, ["commit-tree", tree, "-m", "first"]);
    git(remote, ["update-ref", `refs/heads/${branch}`, commit]);
    git(remote, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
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
  assert.equal(e.code, code);
  return e;
};

test("initLocal: repo/.bare・repo/.git（file）・repo/main を作り、main に空の最初の commit が在る", async () => {
  const t = fresh();
  try {
    const layout = createRepoLayout();
    assert.equal(await layout.exists(t.project), false);
    await layout.initLocal(t.project);
    assert.equal(await layout.exists(t.project), true);
    assert.ok(statSync(join(t.repo, ".bare")).isDirectory());
    assert.ok(statSync(join(t.repo, ".git")).isFile());
    assert.equal(readFileSync(join(t.repo, ".git"), "utf8"), "gitdir: ./.bare\n");
    assert.ok(statSync(join(t.repo, "main")).isDirectory());
    // repo/ で git が通る（cap の起点）
    assert.equal(git(t.repo, ["rev-parse", "--is-bare-repository"]), "true");
    assert.equal(git(t.repo, ["symbolic-ref", "HEAD"]), "refs/heads/main");
    assert.equal(git(t.repo, ["rev-list", "--count", "main"]), "1");
    // 空の tree の commit（file は無い）
    assert.equal(git(t.repo, ["ls-tree", "-r", "main"]), "");
    // repo/main は main の作業ツリーで、汚れていない
    assert.equal(git(join(t.repo, "main"), ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    assert.equal(git(join(t.repo, "main"), ["status", "--porcelain"]), "");
    // repo/ から作業ツリーを切れる（サブエージェント用）
    git(t.repo, ["worktree", "add", "--quiet", "-b", "sub", "sub"]);
    assert.ok(statSync(join(t.repo, "sub")).isDirectory());
    // remote は無い。作者の設定を repo に書いていない
    assert.equal(git(t.repo, ["remote"]), "");
    const config = readFileSync(join(t.repo, ".bare", "config"), "utf8");
    assert.doesNotMatch(config, /\[user\]|\[remote|\[credential/);
  } finally {
    t.done();
  }
});

test("initLocal: repo/ が既に在れば layout_conflict で断り、在った物には触らない", async () => {
  const t = fresh();
  try {
    mkdirSync(t.repo);
    writeFileSync(join(t.repo, "keep.txt"), "keep");
    await refuses(createRepoLayout().initLocal(t.project), "layout_conflict");
    assert.deepEqual(readdirSync(t.repo), ["keep.txt"]);
    // file の repo でも同じ
    rmSync(t.repo, { recursive: true });
    writeFileSync(t.repo, "file");
    await refuses(createRepoLayout().initLocal(t.project), "layout_conflict");
    assert.equal(readFileSync(t.repo, "utf8"), "file");
  } finally {
    t.done();
  }
});

test("git が無い: git_unavailable で断り、repo/ を作らない", async () => {
  const t = fresh();
  try {
    const layout = createRepoLayout({ git: join(t.root, "no-such-git") });
    await refuses(layout.initLocal(t.project), "git_unavailable");
    assert.deepEqual(readdirSync(t.project), []);
    const auth = authOf(makeRemote(t.root, "main"));
    await refuses(layout.cloneInto(t.project, auth), "git_unavailable");
    assert.deepEqual(readdirSync(t.project), []);
    assert.equal(auth.disposed, 1);
  } finally {
    t.done();
  }
});

test("initLocal: 途中で失敗したら作りかけの repo/ を消す", async () => {
  const t = fresh();
  try {
    // 版は答えるが、他は全部失敗する git
    const bad = join(t.root, "bad-git");
    writeFileSync(bad, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "git version 2.36.1"; exit 0; fi\necho "boom" >&2\nexit 1\n', { mode: 0o755 });
    const e = await refuses(createRepoLayout({ git: bad }).initLocal(t.project), "failed");
    assert.match(e.message, /boom/);
    assert.deepEqual(readdirSync(t.project), []);
  } finally {
    t.done();
  }
});

test("cloneInto: 取得して repo/main に既定のブランチを置く。remote 追跡の refspec と refs が在る", async () => {
  const t = fresh();
  try {
    const remote = makeRemote(t.root, "trunk");
    const auth = authOf(remote);
    const layout = createRepoLayout();
    await layout.cloneInto(t.project, auth);
    assert.equal(auth.disposed, 1);
    assert.equal(await layout.exists(t.project), true);
    assert.equal(readFileSync(join(t.repo, ".git"), "utf8"), "gitdir: ./.bare\n");
    // 既定のブランチ（main でない名前でも）が repo/main に出ている
    assert.equal(git(join(t.repo, "main"), ["rev-parse", "--abbrev-ref", "HEAD"]), "trunk");
    assert.equal(readFileSync(join(t.repo, "main", "README.md"), "utf8"), "hello\n");
    assert.equal(git(join(t.repo, "main"), ["status", "--porcelain"]), "");
    assert.equal(git(t.repo, ["config", "--get", "remote.origin.url"]), remote);
    assert.equal(git(t.repo, ["config", "--get-all", "remote.origin.fetch"]), "+refs/heads/*:refs/remotes/origin/*");
    assert.equal(git(t.repo, ["rev-parse", "refs/remotes/origin/trunk"]), git(remote, ["rev-parse", "refs/heads/trunk"]));
  } finally {
    t.done();
  }
});

test("cloneInto: 空のリポジトリは main に空の最初の commit を作る", async () => {
  const t = fresh();
  try {
    const remote = makeRemote(t.root);
    const auth = authOf(remote);
    const layout = createRepoLayout();
    await layout.cloneInto(t.project, auth);
    assert.equal(auth.disposed, 1);
    assert.equal(await layout.exists(t.project), true);
    assert.equal(git(t.repo, ["symbolic-ref", "HEAD"]), "refs/heads/main");
    assert.equal(git(t.repo, ["rev-list", "--count", "main"]), "1");
    assert.equal(git(t.repo, ["ls-tree", "-r", "main"]), "");
    assert.equal(git(join(t.repo, "main"), ["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    assert.equal(git(t.repo, ["config", "--get", "remote.origin.url"]), remote);
    // 先には何も送っていない
    assert.equal(git(remote, ["for-each-ref"]), "");
  } finally {
    t.done();
  }
});

test("cloneInto: 認証の値は git の process にだけ渡り、repo の設定・remote の URL・credential helper に残らない", async () => {
  const t = fresh();
  try {
    const remote = makeRemote(t.root, "main");
    const secret = "s3cret-token-0123456789";
    // 渡った env を記録してから本物の git を呼ぶ
    const seen = join(t.root, "seen.log");
    const spy = join(t.root, "spy-git");
    writeFileSync(spy, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$BANTOU_TEST_SECRET" "$GIT_CONFIG_COUNT:$GIT_CONFIG_KEY_0=$GIT_CONFIG_VALUE_0" "$*" >> "${seen}"\nexec git "$@"\n`, { mode: 0o755 });
    const auth = authOf(remote, { BANTOU_TEST_SECRET: secret });
    await createRepoLayout({ git: spy }).cloneInto(t.project, auth);
    assert.equal(auth.disposed, 1);
    const calls = readFileSync(seen, "utf8").trim().split("\n").map((l) => {
      const [secret, cfg, ...rest] = l.split("|");
      return { secret, cfg, args: rest.join("|") };
    });
    // 取得（clone・fetch）にだけ渡る。host の credential helper は外してある
    const withSecret = calls.filter((c) => c.secret === secret);
    assert.deepEqual(withSecret.map((c) => (/(^| )clone /.test(c.args) ? "clone" : /(^| )fetch /.test(c.args) ? "fetch" : c.args)), ["clone", "fetch"]);
    // 外し方は環境変数（GitAuth.env が GIT_CONFIG_COUNT を持たない時だけ、ここで空の credential.helper を足す）。`-c` は使わない（provider が環境変数で足した helper まで消すため）
    for (const c of withSecret) {
      assert.equal(c.cfg, "1:credential.helper=");
      assert.doesNotMatch(c.args, /credential\.helper/);
    }
    // 引数にも出ない
    for (const c of calls) assert.ok(!c.args.includes(secret));
    // repo/ の下のどの file にも残らない
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    for (const f of walk(t.repo)) assert.ok(!readFileSync(f).includes(secret), `秘密の値が残っている: ${f}`);
    const config = readFileSync(join(t.repo, ".bare", "config"), "utf8");
    assert.doesNotMatch(config, /credential|extraheader|helper/i);
    assert.equal(git(t.repo, ["config", "--get", "remote.origin.url"]), remote);
  } finally {
    t.done();
  }
});

test("cloneInto: 取得に失敗したら repo/ を消し、認証を片付ける。断りの文に秘密の値を出さない", async () => {
  const t = fresh();
  try {
    writeFileSync(join(t.project, "note.txt"), "keep");
    const secret = "s3cret-token-0123456789";
    // 失敗の文に env の値を混ぜる git（本物の git の文に秘密の値が混ざった時の備え）
    const bad = join(t.root, "leaky-git");
    writeFileSync(bad, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "git version 2.36.1"; exit 0; fi\necho "fatal: auth $BANTOU_TEST_SECRET rejected" >&2\nexit 128\n', { mode: 0o755 });
    const auth = authOf(join(t.root, "no-such-remote.git"), { BANTOU_TEST_SECRET: secret });
    const e = await refuses(createRepoLayout({ git: bad }).cloneInto(t.project, auth), "failed");
    assert.ok(!e.message.includes(secret));
    assert.match(e.message, /\*\*\*/);
    assert.equal(auth.disposed, 1);
    assert.deepEqual(readdirSync(t.project), ["note.txt"]);
    // 本物の git で、無い先の取得も同じ
    const auth2 = authOf(join(t.root, "no-such-remote.git"));
    await refuses(createRepoLayout().cloneInto(t.project, auth2), "failed");
    assert.equal(auth2.disposed, 1);
    assert.deepEqual(readdirSync(t.project), ["note.txt"]);
  } finally {
    t.done();
  }
});

test("cloneInto: repo/ が既に在れば layout_conflict で断り、認証を片付ける", async () => {
  const t = fresh();
  try {
    const layout = createRepoLayout();
    await layout.initLocal(t.project);
    const before = git(t.repo, ["rev-parse", "main"]);
    const auth = authOf(makeRemote(t.root, "main"));
    await refuses(layout.cloneInto(t.project, auth), "layout_conflict");
    assert.equal(auth.disposed, 1);
    assert.equal(git(t.repo, ["rev-parse", "main"]), before);
    assert.ok(existsSync(join(t.repo, "main")));
  } finally {
    t.done();
  }
});

test("親の process の GIT_DIR を引き継がない（別のリポジトリを触らない）", async () => {
  const t = fresh();
  const prev = process.env.GIT_DIR;
  try {
    const other = join(t.root, "other.git");
    git(t.root, ["init", "--quiet", "--bare", other]);
    process.env.GIT_DIR = other;
    await createRepoLayout().initLocal(t.project);
    delete process.env.GIT_DIR;
    assert.equal(git(other, ["for-each-ref"]), "");
    assert.equal(git(t.repo, ["rev-list", "--count", "main"]), "1");
  } finally {
    if (prev === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prev;
    t.done();
  }
});

test("プロジェクトのパスが無い: failed で断る（git が無い、とは言わない）。パスは作らない", async () => {
  const t = fresh();
  try {
    const missing = join(t.root, "no-such-project");
    await refuses(createRepoLayout().initLocal(missing), "failed");
    const auth = authOf(makeRemote(t.root, "main"));
    await refuses(createRepoLayout().cloneInto(missing, auth), "failed");
    assert.equal(auth.disposed, 1);
    assert.equal(existsSync(missing), false);
  } finally {
    t.done();
  }
});

test("exists: 繋ぎの切れた置き場（直さずに移した物）は版 1 の形と見ない。repairMoved で直すと見る（外に切った作業ツリーも読める）", async () => {
  const t = fresh();
  try {
    const layout = createRepoLayout();
    await layout.initLocal(t.project);
    git(t.repo, ["worktree", "add", "--quiet", "-b", "sub", "sub"]);
    const outside = join(t.root, "outside-wt");
    git(t.repo, ["worktree", "add", "--quiet", "-b", "out", outside]);
    assert.equal(await layout.hasRemote(t.project), false);
    const moved = join(t.root, "moved");
    renameSync(t.project, moved);
    assert.equal(await layout.exists(moved), false);
    await layout.repairMoved(moved, t.project);
    assert.equal(await layout.exists(moved), true);
    assert.equal(git(join(moved, "repo", "main"), ["status", "--porcelain"]), "");
    assert.equal(git(join(moved, "repo", "sub"), ["rev-parse", "--abbrev-ref", "HEAD"]), "sub");
    assert.equal(git(outside, ["rev-parse", "--abbrev-ref", "HEAD"]), "out");
    assert.ok(!/prunable/.test(git(join(moved, "repo"), ["worktree", "list", "--porcelain"])));
  } finally {
    t.done();
  }
});

test("publishTo: まだ実装していない（#227）", async () => {
  const t = fresh();
  try {
    await refuses(createRepoLayout().publishTo(t.project, authOf("unused")), "failed");
  } finally {
    t.done();
  }
});
