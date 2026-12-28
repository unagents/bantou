import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createRemoteControlSupervisor, type RcStatus, type RemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import { sessionCreateSchema, type SavedSession } from "../src/sessions.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { RepoError, type GitAuth, type RepoConnectionInfo, type RepoConnections, type RepoLayout, type RepoProvider } from "../src/project-repo/contract.js";
import { sessionCwd } from "../src/project-repo/cwd.js";
import { createRepoLayout } from "../src/project-repo/layout.js";
import { createStartedManager } from "./helpers/started-manager.js";
import { z } from "zod";

// session の記録のリポジトリの定義と、起点（cwd）= <path>/repo（#224）。claude は偽物、git は本物（通信はしない。取得の元は disk の bare）
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_TERMINAL_PROMPT: "0" }, input: input ?? "", stdio: ["pipe", "pipe", "pipe"] }).trim();

/** supervisor の偽物（add に渡った物を控える。起動の組み立ては持たない = 会話の道は記録から起点を決める）。 */
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const added: Record<string, { cwd?: string } | undefined> = {};
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  const sup = {
    add: (p: ProjectConfig, o?: { cwd?: string }) => {
      if (map.has(p.name)) throw new Error("既に存在");
      added[p.name] = o;
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => ({ ...map.get(n)! }),
    stop: async (n: string) => ({ ...map.get(n)! }),
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, added };
}

/** 接続の台帳の偽物。接続の先は disk の bare（<remotes>/<owner>/<name>.git）。 */
function fakeConnections(remotes: string, infos: RepoConnectionInfo[]) {
  const SECRET = "s3cret-token-0123456789";
  const calls: string[] = [];
  let disposed = 0;
  const urlOf = (r: { owner: string; name: string }): string => join(remotes, r.owner, `${r.name}.git`);
  const provider: RepoProvider = {
    kind: "gitea",
    listRepos: async () => [],
    createRepo: async (connection, input) => {
      calls.push(`create:${connection}:${input.owner}/${input.name}:${input.private ? "private" : "public"}`);
      if (existsSync(urlOf(input))) throw new RepoError("exists", `同じ名前のリポジトリが在る: ${input.owner}/${input.name}`);
      mkdirSync(join(remotes, input.owner), { recursive: true });
      git(remotes, ["init", "--quiet", "--bare", urlOf(input)]);
      return { owner: input.owner, name: input.name, private: input.private, defaultBranch: null };
    },
    gitAuth: async (connection, repo): Promise<GitAuth> => {
      calls.push(`auth:${connection}:${repo.owner}/${repo.name}`);
      return { url: urlOf(repo), env: { BANTOU_TEST_SECRET: SECRET }, dispose: async () => void disposed++ };
    },
  };
  const connections: RepoConnections = {
    list: () => infos,
    get: (id) => infos.find((i) => i.id === id),
    provider: (kind) => (kind === "gitea" ? provider : undefined),
    remove: async () => {},
  };
  return { connections, calls, SECRET, urlOf, disposed: () => disposed };
}

/** 接続の先に、file 1 つの commit が branch に在るリポジトリを置く。 */
const seedRemote = (remote: string, branch: string): void => {
  mkdirSync(join(remote, ".."), { recursive: true });
  git(join(remote, ".."), ["init", "--quiet", "--bare", remote]);
  const blob = git(remote, ["hash-object", "-w", "--stdin"], "hello\n");
  const tree = git(remote, ["mktree"], `100644 blob ${blob}\tREADME.md\n`);
  git(remote, ["update-ref", `refs/heads/${branch}`, git(remote, ["commit-tree", tree, "-m", "first"])]);
  git(remote, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
};

const CONN: RepoConnectionInfo = { id: "c1", kind: "gitea", label: "gitea.example / me", baseUrl: "https://gitea.example", owners: ["me", "org1"], state: "ok" };

let dir: string;
let config: Config;
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "center-prj-repo-")));
  config = parseConfig({ conversationView: true, workspace: join(dir, "ws"), projects: [] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const setup = (extra: Partial<Parameters<typeof createStartedManager>[0]> = {}) => {
  const fs = fakeSupervisor();
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const centerStore = createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), () => {});
  const launches = join(dir, "launches.jsonl");
  const mgr = createStartedManager({ config, supervisor: fs.sup, store, centerStore, log: () => {}, waitMs: 0, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], env: { FAKE_ARGV_LOG: launches } }, ...extra });
  mgrs.push(mgr);
  /** 偽の claude が起きた時の作業 dir（起動の順）。 */
  const cwds = (): string[] => (existsSync(launches) ? readFileSync(launches, "utf8").trim().split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { cwd: string }).cwd) : []);
  return { ...fs, mgr, cwds };
};
const savedRecords = (): SavedSession[] => (existsSync(join(dir, "sessions.json")) ? (JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")) as SavedSession[]) : []);
const refuses = async (p: Promise<unknown>, code: string): Promise<RepoError> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof RepoError, `RepoError で断る（実際: ${String(e)}）`);
  assert.equal(e.code, code);
  return e;
};

test("sessionCwd: repository の在る記録は <path>/repo、無い記録は path", () => {
  assert.equal(sessionCwd({ path: "/p/a" }), "/p/a");
  assert.equal(sessionCwd({ path: "/p/a", repository: null }), "/p/a");
  assert.equal(sessionCwd({ path: "/p/a", repository: { layout: 1, ref: { kind: "local" } } }), join("/p/a", "repo"));
});

test("session_create の入力: repository は省略でき、mode ごとの形を受ける。形の違う物は断る", () => {
  const schema = z.object(sessionCreateSchema);
  assert.equal(schema.parse({ name: "a" }).repository, undefined);
  assert.deepEqual(schema.parse({ name: "a", repository: { mode: "local" } }).repository, { mode: "local" });
  assert.deepEqual(schema.parse({ name: "a", repository: { mode: "existing", connection: "c1", owner: "me", name: "r" } }).repository, { mode: "existing", connection: "c1", owner: "me", name: "r" });
  assert.deepEqual(schema.parse({ name: "a", repository: { mode: "new", connection: "c1", owner: "me", name: "r", private: false } }).repository, { mode: "new", connection: "c1", owner: "me", name: "r", private: false });
  assert.equal(schema.safeParse({ name: "a", repository: { mode: "existing", connection: "c1" } }).success, false);
  assert.equal(schema.safeParse({ name: "a", repository: { mode: "other" } }).success, false);
});

test("create（repository 省略）: ローカル git を <path>/repo に作り、記録に定義を持ち、起点は <path>/repo。path はプロジェクトのパスのまま", async () => {
  const { mgr, added, cwds } = setup();
  const r = await mgr.create({ name: "p1" });
  const path = join(dir, "ws", "p1");
  assert.equal(r.path, path);
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(await createRepoLayout().exists(path), true);
  assert.equal(git(join(path, "repo"), ["rev-list", "--count", "main"]), "1");
  // 記録
  const rec = savedRecords().find((s) => s.name === "p1");
  assert.equal(rec?.path, path);
  assert.deepEqual(rec?.repository, { layout: 1, ref: { kind: "local" } });
  // supervisor へ渡す起点と、実際に起きた process の作業 dir
  assert.equal(added.p1?.cwd, join(path, "repo"));
  assert.deepEqual(cwds(), [join(path, "repo")]);
  // 一覧でも同じ
  assert.deepEqual(mgr.list().find((s) => s.name === "p1")?.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(mgr.list().find((s) => s.name === "p1")?.path, path);
  // center の自前の file（会話の lock）は path の直下のまま（repo/ の中に置かない）
  assert.ok(existsSync(join(path, "conversation.lock")));
  assert.equal(existsSync(join(path, "repo", "conversation.lock")), false);
});

test("create（mode: local・path 指定）: 指定の path の下に repo/ を作る", async () => {
  const { mgr, cwds } = setup();
  const path = join(dir, "elsewhere", "proj");
  const r = await mgr.create({ name: "p2", path, repository: { mode: "local" } });
  assert.equal(r.path, path);
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.deepEqual(cwds(), [join(path, "repo")]);
});

test("起こし直し・眠りからの起床・center の再起動後の復帰でも、起点は <path>/repo", async () => {
  const first = setup();
  await first.mgr.create({ name: "p3" });
  const repo = join(dir, "ws", "p3", "repo");
  await first.mgr.restartFresh("p3");
  await first.mgr.sleep("p3");
  await first.mgr.wake("p3");
  assert.deepEqual(first.cwds(), [repo, repo, repo]);
  await first.mgr.stop("p3");
  // 新しい center（同じ記録の file）
  const second = setup();
  await second.mgr.restore();
  assert.deepEqual(second.mgr.list().find((s) => s.name === "p3")?.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(second.added.p3?.cwd, repo);
  await second.mgr.start("p3");
  const all = second.cwds();
  assert.ok(all.length >= 4);
  assert.deepEqual([...new Set(all)], [repo]);
});

test("改名（path は変えない）: 記録の定義は残り、新しい名前でも起点は <path>/repo", async () => {
  const { mgr, added, cwds } = setup();
  await mgr.create({ name: "p6" });
  const path = join(dir, "ws", "p6");
  const r = await mgr.update({ name: "p6", newName: "p6b" });
  assert.equal(r.path, path);
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.deepEqual(savedRecords().find((x) => x.name === "p6b")?.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(added.p6b?.cwd, join(path, "repo"));
  assert.deepEqual(cwds(), [join(path, "repo"), join(path, "repo")]);
});

test("claude 以外（codex）の session: 定義は agent-sessions.json の記録に入り、起点は <path>/repo", async () => {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  try {
    const { mgr, added } = setup({ agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}) });
    const r = await mgr.create({ name: "cx1", agent: "codex", start: false });
    const path = join(dir, "ws", "cx1");
    assert.equal(r.agent, "codex");
    assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
    const rec = (JSON.parse(readFileSync(join(dir, "agent-sessions.json"), "utf8")) as SavedSession[]).find((x) => x.name === "cx1");
    assert.equal(rec?.agent, "codex");
    assert.deepEqual(rec?.repository, { layout: 1, ref: { kind: "local" } });
    assert.equal(added.cx1?.cwd, join(path, "repo"));
    assert.equal(await createRepoLayout().exists(path), true);
  } finally {
    process.env.PATH = oldPath;
  }
});

test("repository の無い記録（この仕組みの前の session）: 今まで通り path で起き、記録に定義を足さない（新しい置き場は用意するだけ。#228）", async () => {
  const path = join(dir, "old", "proj");
  mkdirSync(path, { recursive: true });
  const old = { name: "old1", conversation: true, path, permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z" };
  writeFileSync(join(dir, "sessions.json"), JSON.stringify([old]));
  const { mgr, added, cwds } = setup();
  await mgr.restore();
  const info = mgr.list().find((s) => s.name === "old1");
  assert.equal(info?.path, path);
  assert.equal(info?.repository, null);
  assert.equal(added.old1?.cwd, undefined);
  await mgr.start("old1");
  await mgr.restartFresh("old1");
  assert.deepEqual([...new Set(cwds())], [path]);
  // #228（D11）: center の起動で新しい置き場は用意される。引継ぎの無い起動し直しでは、起点は替わらない
  assert.equal(await createRepoLayout().exists(path), true);
  assert.deepEqual(info?.repositoryMigration, { state: "prepared" });
  // 保存し直しても定義は付かない
  await mgr.updateSettings("old1", { instructions: "x" });
  const rec = savedRecords().find((s) => s.name === "old1");
  assert.equal(rec?.path, path);
  assert.equal("repository" in (rec ?? {}), false);
});

test("create（mode: existing）: 接続の先から取得して置き、記録に接続と先を持つ。認証は repo/ に残らず、片付く", async () => {
  const remotes = join(dir, "remotes");
  const c = fakeConnections(remotes, [CONN]);
  seedRemote(c.urlOf({ owner: "org1", name: "app" }), "trunk");
  const { mgr, cwds } = setup({ repoConnections: c.connections });
  const r = await mgr.create({ name: "p4", repository: { mode: "existing", connection: "c1", owner: "org1", name: "app" } });
  const path = join(dir, "ws", "p4");
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "org1", name: "app" } });
  assert.deepEqual(savedRecords().find((s) => s.name === "p4")?.repository, { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "org1", name: "app" } });
  assert.deepEqual(c.calls, ["auth:c1:org1/app"]);
  assert.equal(c.disposed(), 1);
  assert.equal(readFileSync(join(path, "repo", "main", "README.md"), "utf8"), "hello\n");
  assert.equal(git(join(path, "repo", "main"), ["rev-parse", "--abbrev-ref", "HEAD"]), "trunk");
  assert.equal(git(join(path, "repo"), ["config", "--get", "remote.origin.url"]), c.urlOf({ owner: "org1", name: "app" }));
  const config = readFileSync(join(path, "repo", ".bare", "config"), "utf8");
  assert.ok(!config.includes(c.SECRET));
  assert.doesNotMatch(config, /credential|extraheader|helper/i);
  assert.deepEqual(cwds(), [join(path, "repo")]);
});

test("create（mode: new）: 接続の先に作ってから取得する（private 省略 = true）。空の先は main に空の最初の commit", async () => {
  const remotes = join(dir, "remotes");
  mkdirSync(remotes, { recursive: true });
  const c = fakeConnections(remotes, [CONN]);
  const { mgr, cwds } = setup({ repoConnections: c.connections });
  const r = await mgr.create({ name: "p5", repository: { mode: "new", connection: "c1", owner: "me", name: "fresh" } });
  const path = join(dir, "ws", "p5");
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "me", name: "fresh" } });
  assert.deepEqual(c.calls, ["create:c1:me/fresh:private", "auth:c1:me/fresh"]);
  assert.equal(c.disposed(), 1);
  assert.ok(existsSync(c.urlOf({ owner: "me", name: "fresh" })));
  assert.equal(git(join(path, "repo"), ["rev-list", "--count", "main"]), "1");
  assert.equal(git(join(path, "repo"), ["config", "--get", "remote.origin.url"]), c.urlOf({ owner: "me", name: "fresh" }));
  assert.deepEqual(cwds(), [join(path, "repo")]);
  // private: false を渡せる
  await mgr.create({ name: "p5b", repository: { mode: "new", connection: "c1", owner: "me", name: "open", private: false } });
  assert.equal(c.calls[2], "create:c1:me/open:public");
});

test("create: 接続の台帳が無い・接続が無い・種類の実装が無いは no_connection、接続し直しは needs_reauth。何も作らない", async () => {
  const choice = { mode: "existing" as const, connection: "c1", owner: "org1", name: "app" };
  const none = setup();
  await refuses(none.mgr.create({ name: "n1", repository: choice }), "no_connection");
  await refuses(none.mgr.create({ name: "n1", repository: { ...choice, mode: "new" } }), "no_connection");
  const c = fakeConnections(join(dir, "remotes"), [CONN, { ...CONN, id: "c2", state: "needs-reauth", reason: "期限切れ" }, { ...CONN, id: "c3", kind: "github" }]);
  const some = setup({ repoConnections: c.connections });
  await refuses(some.mgr.create({ name: "n2", repository: { ...choice, connection: "gone" } }), "no_connection");
  await refuses(some.mgr.create({ name: "n2", repository: { ...choice, connection: "c2" } }), "needs_reauth");
  await refuses(some.mgr.create({ name: "n2", repository: { ...choice, connection: "c3" } }), "no_connection");
  assert.deepEqual(c.calls, []);
  for (const m of [none, some]) assert.deepEqual(m.mgr.list(), []);
  assert.deepEqual(savedRecords(), []);
  // プロジェクトのパスも作っていない
  assert.equal(existsSync(join(dir, "ws", "n1")), false);
  assert.equal(existsSync(join(dir, "ws", "n2")), false);
});

test("create: 取得に失敗したら repo/ を残さず、記録も一覧も増えない。同じ名前でやり直せる", async () => {
  const remotes = join(dir, "remotes");
  const c = fakeConnections(remotes, [CONN]);
  const { mgr, added, cwds } = setup({ repoConnections: c.connections });
  // 先に無いリポジトリ
  const e = await refuses(mgr.create({ name: "f1", repository: { mode: "existing", connection: "c1", owner: "org1", name: "missing" } }), "failed");
  assert.ok(!e.message.includes(c.SECRET));
  assert.equal(c.disposed(), 1);
  assert.equal(existsSync(join(dir, "ws", "f1", "repo")), false);
  assert.deepEqual(mgr.list(), []);
  assert.deepEqual(savedRecords(), []);
  assert.equal(added.f1, undefined);
  assert.deepEqual(cwds(), []);
  // 新規作成で同じ名前が在る（provider の断り）も同じ
  seedRemote(c.urlOf({ owner: "org1", name: "app" }), "main");
  await refuses(mgr.create({ name: "f1", repository: { mode: "new", connection: "c1", owner: "org1", name: "app" } }), "exists");
  assert.equal(existsSync(join(dir, "ws", "f1", "repo")), false);
  assert.deepEqual(mgr.list(), []);
  // やり直せる
  const r = await mgr.create({ name: "f1", repository: { mode: "existing", connection: "c1", owner: "org1", name: "app" } });
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "gitea", connection: "c1", owner: "org1", name: "app" } });
});

test("create: path に repo が既に在れば layout_conflict で断り、在った物に触らず、記録も増えない", async () => {
  const path = join(dir, "has-repo");
  mkdirSync(join(path, "repo"), { recursive: true });
  writeFileSync(join(path, "repo", "keep.txt"), "keep");
  const { mgr } = setup();
  await refuses(mgr.create({ name: "c1", path }), "layout_conflict");
  assert.deepEqual(readdirSync(join(path, "repo")), ["keep.txt"]);
  assert.deepEqual(mgr.list(), []);
  assert.deepEqual(savedRecords(), []);
});

test("create: 削除の後に同じ名前（同じ path）で作り直すと、残っていた版 1 の置き場をそのまま使う（中身が残り、commit は増えない）", async () => {
  const logs: string[] = [];
  const { mgr, cwds } = setup({ log: (m: string) => void logs.push(m) });
  await mgr.create({ name: "r1" });
  const repo = join(dir, "ws", "r1", "repo");
  writeFileSync(join(repo, "main", "work.txt"), "work");
  git(join(repo, "main"), ["add", "work.txt"]);
  git(join(repo, "main"), ["commit", "--quiet", "-m", "work"]);
  git(repo, ["worktree", "add", "--quiet", "-b", "sub", "sub"]);
  const head = git(repo, ["rev-parse", "main"]);
  await mgr.delete("r1");
  assert.ok(existsSync(join(repo, "main", "work.txt")), "削除は path を消さない");
  const r = await mgr.create({ name: "r1" });
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.deepEqual(savedRecords().find((s) => s.name === "r1")?.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(git(repo, ["rev-parse", "main"]), head);
  assert.equal(git(repo, ["rev-list", "--count", "main"]), "2");
  assert.equal(readFileSync(join(repo, "main", "work.txt"), "utf8"), "work");
  assert.ok(existsSync(join(repo, "sub")));
  assert.deepEqual(cwds(), [repo, repo]);
  assert.ok(logs.some((l) => l.includes("既に在るリポジトリの置き場をそのまま使う: r1") && !l.includes("remote")));
});

test("create: そのまま使う置き場に remote が付いていても、記録はローカル git のまま（remote に触らず、log に 1 行）。保存に失敗しても在った置き場は消さない", async () => {
  const remotes = join(dir, "remotes");
  const c = fakeConnections(remotes, [CONN]);
  seedRemote(c.urlOf({ owner: "org1", name: "app" }), "main");
  const logs: string[] = [];
  const { mgr } = setup({ repoConnections: c.connections, log: (m: string) => void logs.push(m) });
  await mgr.create({ name: "r2", repository: { mode: "existing", connection: "c1", owner: "org1", name: "app" } });
  const repo = join(dir, "ws", "r2", "repo");
  await mgr.delete("r2");
  const r = await mgr.create({ name: "r2" });
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(git(repo, ["config", "--get", "remote.origin.url"]), c.urlOf({ owner: "org1", name: "app" }));
  const line = logs.filter((l) => l.includes("既に在るリポジトリの置き場をそのまま使う: r2"));
  assert.equal(line.length, 1);
  assert.match(line[0]!, /remote が付いているが、記録はローカル git のまま/);
  assert.ok(!line[0]!.includes(c.SECRET));
  // 在った置き場を使う作成が保存で失敗しても、置き場は消さない
  await mgr.delete("r2");
  const { rmSync, renameSync } = await import("node:fs");
  renameSync(join(dir, "sessions.json"), join(dir, "sessions.json.keep"));
  mkdirSync(join(dir, "sessions.json"));
  await assert.rejects(mgr.create({ name: "r2" }), /状態ファイルに保存できない/);
  assert.equal(readFileSync(join(repo, "main", "README.md"), "utf8"), "hello\n");
  rmSync(join(dir, "sessions.json"), { recursive: true });
});

test("create: existing・new は、repo/ が在れば（版 1 の形でも）layout_conflict で断る。接続の先には作らない", async () => {
  const remotes = join(dir, "remotes");
  mkdirSync(remotes, { recursive: true });
  const c = fakeConnections(remotes, [CONN]);
  seedRemote(c.urlOf({ owner: "org1", name: "app" }), "main");
  const { mgr } = setup({ repoConnections: c.connections });
  await mgr.create({ name: "r3" });
  const repo = join(dir, "ws", "r3", "repo");
  const head = git(repo, ["rev-parse", "main"]);
  await mgr.delete("r3");
  await refuses(mgr.create({ name: "r3", repository: { mode: "existing", connection: "c1", owner: "org1", name: "app" } }), "layout_conflict");
  await refuses(mgr.create({ name: "r3", repository: { mode: "new", connection: "c1", owner: "me", name: "fresh" } }), "layout_conflict");
  assert.deepEqual(c.calls, []);
  assert.equal(existsSync(c.urlOf({ owner: "me", name: "fresh" })), false);
  assert.equal(git(repo, ["rev-parse", "main"]), head);
  assert.deepEqual(mgr.list(), []);
});

test("create: 版 1 の形でない repo（.bare が無い・main が作業ツリーでない・.git の中身が違う）は、ローカル git でも layout_conflict", async () => {
  const { mgr } = setup();
  const layout = createRepoLayout();
  const mk = async (name: string, breakIt: (repo: string) => void): Promise<void> => {
    const path = join(dir, "odd", name);
    mkdirSync(path, { recursive: true });
    await layout.initLocal(path);
    breakIt(join(path, "repo"));
    assert.equal(await layout.exists(path), false, name);
    await refuses(mgr.create({ name, path }), "layout_conflict");
  };
  const { rmSync } = await import("node:fs");
  await mk("o1", (repo) => rmSync(join(repo, ".bare"), { recursive: true }));
  await mk("o2", (repo) => rmSync(join(repo, "main", ".git")));
  await mk("o3", (repo) => writeFileSync(join(repo, ".git"), "gitdir: ./elsewhere\n"));
  await mk("o4", (repo) => rmSync(join(repo, "main"), { recursive: true }));
  assert.deepEqual(mgr.list(), []);
  assert.deepEqual(savedRecords(), []);
});

test("update（path の変更）: リポジトリを持つ session は move でだけ変えられる。move は作業ツリーの繋ぎを全部直す", async () => {
  const { mgr, added, cwds } = setup();
  await mgr.create({ name: "u1" });
  const old = join(dir, "ws", "u1");
  writeFileSync(join(old, "repo", "main", "work.txt"), "work");
  git(join(old, "repo"), ["worktree", "add", "--quiet", "-b", "sub", "sub"]);
  // 新しい path を作るだけの変更は断り、何も変えない
  await assert.rejects(mgr.update({ name: "u1", path: join(dir, "new-only") }), /リポジトリを持つ session の path は、移動（move）でだけ変えられる/);
  await assert.rejects(mgr.update({ name: "u1", newName: "u2", path: join(dir, "new-only") }), /移動（move）でだけ変えられる/);
  assert.equal(existsSync(join(dir, "new-only")), false);
  assert.equal(mgr.list().find((s) => s.name === "u1")?.path, old);
  assert.equal(savedRecords().find((s) => s.name === "u1")?.path, old);
  assert.deepEqual(cwds(), [join(old, "repo")]);
  // 移動
  const np = join(dir, "moved", "u1");
  const r = await mgr.update({ name: "u1", path: np, move: true });
  assert.equal(r.path, np);
  assert.deepEqual(r.repository, { layout: 1, ref: { kind: "local" } });
  assert.equal(existsSync(old), false);
  assert.equal(added.u1?.cwd, join(np, "repo"));
  assert.equal(cwds().at(-1), join(np, "repo"));
  assert.equal(await createRepoLayout().exists(np), true);
  // main も、切ってあった作業ツリーも、移した先で git として動く
  assert.equal(git(join(np, "repo", "main"), ["status", "--porcelain"]), "?? work.txt");
  assert.equal(git(join(np, "repo", "sub"), ["rev-parse", "--abbrev-ref", "HEAD"]), "sub");
  const listed = git(join(np, "repo"), ["worktree", "list", "--porcelain"]);
  assert.ok(listed.includes(`worktree ${join(np, "repo", "main")}`) && listed.includes(`worktree ${join(np, "repo", "sub")}`), listed);
  assert.ok(!listed.includes(old) && !/prunable/.test(listed), listed);
});

test("update（move）: 作業ツリーの繋ぎを直せなければ、移動を戻して何も変えない", async () => {
  const real = createRepoLayout();
  let fail = true;
  const repoLayout = { ...real, repairMoved: async (to: string, from: string) => { if (fail) { fail = false; throw new RepoError("failed", "直せない"); } return real.repairMoved(to, from); } };
  const { mgr } = setup({ repoLayout });
  await mgr.create({ name: "u3" });
  const old = join(dir, "ws", "u3");
  const np = join(dir, "moved3");
  await assert.rejects(mgr.update({ name: "u3", path: np, move: true }), /session を更新できない（元に戻した）: 直せない/);
  assert.equal(existsSync(np), false);
  assert.equal(mgr.list().find((s) => s.name === "u3")?.path, old);
  assert.equal(savedRecords().find((s) => s.name === "u3")?.path, old);
  assert.equal(await real.exists(old), true);
  assert.equal(git(join(old, "repo", "main"), ["status", "--porcelain"]), "");
  assert.ok(!/prunable/.test(git(join(old, "repo"), ["worktree", "list", "--porcelain"])));
});

test("update（move）: 繋ぎを直した後の段で失敗しても、移動を戻し、元の場所の作業ツリーが全部読める", async () => {
  const { mgr } = setup({ renameRemoteSession: (o: string) => { if (o === "u4") throw new Error("付け替え失敗"); } });
  await mgr.create({ name: "u4" });
  const old = join(dir, "ws", "u4");
  git(join(old, "repo"), ["worktree", "add", "--quiet", "-b", "sub", "sub"]);
  const np = join(dir, "moved4");
  await assert.rejects(mgr.update({ name: "u4", newName: "u5", path: np, move: true }), /session を更新できない（元に戻した）: 付け替え失敗/);
  assert.equal(existsSync(np), false);
  assert.equal(mgr.list().find((s) => s.name === "u4")?.path, old);
  assert.equal(savedRecords().find((s) => s.name === "u4")?.path, old);
  assert.equal(await createRepoLayout().exists(old), true);
  assert.equal(git(join(old, "repo", "main"), ["status", "--porcelain"]), "");
  assert.equal(git(join(old, "repo", "sub"), ["rev-parse", "--abbrev-ref", "HEAD"]), "sub");
  const listed = git(join(old, "repo"), ["worktree", "list", "--porcelain"]);
  assert.ok(!listed.includes(np) && !/prunable/.test(listed), listed);
});

test("create: git が使えなければ git_unavailable で断り、記録も repo/ も残さない", async () => {
  const { mgr } = setup({ repoLayout: createRepoLayout({ git: join(dir, "no-such-git") }) });
  await refuses(mgr.create({ name: "g1" }), "git_unavailable");
  assert.equal(existsSync(join(dir, "ws", "g1", "repo")), false);
  assert.deepEqual(mgr.list(), []);
  assert.deepEqual(savedRecords(), []);
});

test("create: 記録を保存できなければ、作った repo/ を消す", async () => {
  const { mgr } = setup();
  await mgr.restore();
  // 記録を読み終えた後で、記録の file の場所を dir にして、保存を失敗させる
  mkdirSync(join(dir, "sessions.json"));
  await assert.rejects(mgr.create({ name: "s1" }), /状態ファイルに保存できない/);
  assert.equal(existsSync(join(dir, "ws", "s1", "repo")), false);
  assert.deepEqual(mgr.list(), []);
});

test("create: 置き場を作る物（RepoLayout）は差し替えられ、選び方に合う口が 1 回だけ呼ばれる", async () => {
  const calls: string[] = [];
  const layout: RepoLayout = {
    exists: async () => false,
    initLocal: async (p) => void calls.push(`initLocal:${p}`),
    cloneInto: async (p, auth) => {
      calls.push(`cloneInto:${p}:${auth.url}`);
      await auth.dispose();
    },
    publishTo: async () => void calls.push("publishTo"),
  };
  const c = fakeConnections(join(dir, "remotes"), [CONN]);
  const { mgr } = setup({ repoLayout: layout, repoConnections: c.connections });
  await mgr.create({ name: "l1", start: false });
  await mgr.create({ name: "l2", start: false, repository: { mode: "existing", connection: "c1", owner: "me", name: "r" } });
  assert.deepEqual(calls, [`initLocal:${join(dir, "ws", "l1")}`, `cloneInto:${join(dir, "ws", "l2")}:${c.urlOf({ owner: "me", name: "r" })}`]);
});

test("supervisor の起動の組み立て（conversationLaunch）: cwd を渡した project は、その cwd で起こす。渡さなければ project.path", async () => {
  const cfg = parseConfig({ remoteControl: { claude: "fake-claude" }, logDir: "/nonexistent/logs" }, "/nonexistent/c.json");
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: () => {},
    spawnImpl: () => {
      throw new Error("起こさない");
    },
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  const project: ProjectConfig = { name: "r1", path: "/nonexistent/ws/r1", spawn: "same-dir", permissionMode: "auto", autostart: false };
  sup.add(project, { wrapper: true, cwd: "/nonexistent/ws/r1/repo" });
  sup.add({ ...project, name: "r2", path: "/nonexistent/ws/r2" }, { wrapper: true });
  assert.ok(sup.conversationLaunch);
  const a = await sup.conversationLaunch("r1");
  assert.ok(a.ok, a.ok ? "" : a.error);
  assert.equal(a.cwd, "/nonexistent/ws/r1/repo");
  // 一覧の path はプロジェクトのパスのまま
  assert.equal(sup.status("r1").path, "/nonexistent/ws/r1");
  const b = await sup.conversationLaunch("r2");
  assert.ok(b.ok, b.ok ? "" : b.error);
  assert.equal(b.cwd, "/nonexistent/ws/r2");
});
