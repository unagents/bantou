import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { graphql } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createEventHub, type SessionsEvent } from "../src/events.js";
import { buildSchema } from "../src/graphql/schema.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { SavedSession } from "../src/sessions.js";
import type { ProjectSettings } from "../src/project-settings.js";
import { RepoError, type GitAuth, type RepoConnectionInfo, type RepoConnections, type RepoProvider } from "../src/project-repo/contract.js";
import { registerTools } from "../src/tools.js";
import { createStartedManager } from "./helpers/started-manager.js";

// session のリポジトリの付け替え（publishRepository・session_repository_publish・publishSessionRepository。#227）。
// claude は偽物、git は本物（通信はしない。接続の先は disk の bare）
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const IDENT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT, GIT_TERMINAL_PROMPT: "0" }, input: input ?? "", stdio: ["pipe", "pipe", "pipe"] }).trim();

/** supervisor の偽物（起動・停止の回数を控える）。 */
function fakeSupervisor() {
  const map = new Map<string, RcStatus>();
  const ops: string[] = [];
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  const sup = {
    add: (p: ProjectConfig) => {
      if (map.has(p.name)) throw new Error("既に存在");
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => void (ops.push(`remove:${n}`), map.delete(n)),
    start: async (n: string) => (ops.push(`start:${n}`), { ...map.get(n)! }),
    stop: async (n: string) => (ops.push(`stop:${n}`), { ...map.get(n)! }),
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, ops };
}

const SECRET = "s3cret-token-0123456789";

/** 接続の台帳の偽物。接続の先は disk の bare（<remotes>/<owner>/<name>.git）。hooks で各段の振る舞いを差し替える。 */
function fakeConnections(remotes: string, infos: RepoConnectionInfo[]) {
  const calls: string[] = [];
  let disposed = 0;
  const urlOf = (r: { owner: string; name: string }): string => join(remotes, r.owner, `${r.name}.git`);
  const hooks: { afterCreate?: (url: string) => void | Promise<void>; gitAuth?: () => Promise<GitAuth> } = {};
  const provider: RepoProvider = {
    kind: "gitea",
    listRepos: async () => [],
    createRepo: async (connection, input) => {
      calls.push(`create:${connection}:${input.owner}/${input.name}:${input.private ? "private" : "public"}`);
      if (existsSync(urlOf(input))) throw new RepoError("exists", `同じ名前のリポジトリが在る: ${input.owner}/${input.name}`);
      mkdirSync(join(remotes, input.owner), { recursive: true });
      git(remotes, ["init", "--quiet", "--bare", urlOf(input)]);
      await hooks.afterCreate?.(urlOf(input));
      return { owner: input.owner, name: input.name, private: input.private, defaultBranch: null };
    },
    gitAuth: async (connection, repo): Promise<GitAuth> => {
      calls.push(`auth:${connection}:${repo.owner}/${repo.name}`);
      if (hooks.gitAuth) return hooks.gitAuth();
      return { url: urlOf(repo), env: { BANTOU_TEST_SECRET: SECRET }, dispose: async () => void disposed++ };
    },
  };
  const connections: RepoConnections = {
    list: () => infos,
    get: (id) => infos.find((i) => i.id === id),
    provider: (kind) => (kind === "gitea" ? provider : undefined),
    remove: async () => {},
  };
  return { connections, calls, urlOf, hooks, disposed: () => disposed };
}

const CONN: RepoConnectionInfo = { id: "c1", kind: "gitea", label: "gitea.example / me", baseUrl: "https://gitea.example", owners: ["me", "org1"], state: "ok" };
const STALE: RepoConnectionInfo = { ...CONN, id: "c2", state: "needs-reauth", reason: "token が無効" };

let dir: string;
let config: Config;
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "center-prj-publish-")));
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
  const c = fakeConnections(join(dir, "remotes"), [CONN, STALE]);
  const events = createEventHub();
  const seen: SessionsEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const logs: string[] = [];
  const mgr = createStartedManager({ config, supervisor: fs.sup, store, centerStore, log: (m) => logs.push(m), waitMs: 0, events, repoConnections: c.connections, conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], env: { FAKE_ARGV_LOG: launches } }, ...extra });
  mgrs.push(mgr);
  /** 偽の claude が起きた回数。 */
  const launchCount = (): number => (existsSync(launches) ? readFileSync(launches, "utf8").trim().split("\n").filter(Boolean).length : 0);
  return { ...fs, mgr, c, seen, logs, launchCount };
};
const savedRecords = (): SavedSession[] => (existsSync(join(dir, "sessions.json")) ? (JSON.parse(readFileSync(join(dir, "sessions.json"), "utf8")) as SavedSession[]) : []);
const refuses = async (p: Promise<unknown>, code: string): Promise<RepoError> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof RepoError, `RepoError で断る（実際: ${String(e)}）`);
  assert.equal(e.code, code, e.message);
  return e;
};
const LOCAL = { layout: 1, ref: { kind: "local" } };
const REMAINS = /接続の先のリポジトリ org1\/app は作成済みで、残っている/;
/** session の置き場の main に commit を 1 つ足す。返すのは main の oid。 */
const commitIn = (path: string): string => {
  const main = join(path, "repo", "main");
  writeFileSync(join(main, "README.md"), "hello\n");
  git(main, ["add", "."]);
  git(main, ["commit", "--quiet", "-m", "first"]);
  return git(main, ["rev-parse", "HEAD"]);
};
/** 記録・一覧・置き場が、付け替える前（ローカル git・remote 無し）のまま。 */
const assertStillLocal = (mgr: { list(): { name: string; repository?: unknown }[] }, name: string, path: string): void => {
  assert.deepEqual(mgr.list().find((s) => s.name === name)?.repository, LOCAL);
  assert.deepEqual(savedRecords().find((s) => s.name === name)?.repository, LOCAL);
  assert.equal(git(join(path, "repo"), ["remote"]), "");
  assert.equal(git(join(path, "repo"), ["for-each-ref", "refs/remotes"]), "");
};

test("publishRepository: 接続の先に作って送り、記録の定義を替える。session は動いたまま（起動し直さない・名前・path は同じ）", async () => {
  const { mgr, c, seen, ops, logs, launchCount } = setup();
  const created = await mgr.create({ name: "p1" });
  const path = join(dir, "ws", "p1");
  const oid = commitIn(path);
  const before = { launches: launchCount(), ops: [...ops], state: mgr.list()[0]!.state };
  seen.length = 0;

  const r = await mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" });
  const ref = { kind: "gitea", connection: "c1", owner: "org1", name: "app" };
  assert.deepEqual(r.repository, { layout: 1, ref });
  assert.equal(r.name, "p1");
  assert.equal(r.path, created.path);
  // private 省略 = true。作る → 認証 の順で 1 回ずつ。認証は片付く
  assert.deepEqual(c.calls, ["create:c1:org1/app:private", "auth:c1:org1/app"]);
  assert.equal(c.disposed(), 1);
  // 先に届いている。置き場に remote が付き、秘密の値は無い
  const remote = c.urlOf({ owner: "org1", name: "app" });
  assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), oid);
  assert.equal(git(join(path, "repo"), ["config", "--get", "remote.origin.url"]), remote);
  assert.equal(git(join(path, "repo"), ["rev-parse", "refs/remotes/origin/main"]), oid);
  assert.ok(!readFileSync(join(path, "repo", ".bare", "config"), "utf8").includes(SECRET));
  // 記録・一覧
  assert.deepEqual(savedRecords().find((s) => s.name === "p1")?.repository, { layout: 1, ref });
  assert.deepEqual(mgr.list().find((s) => s.name === "p1")?.repository, { layout: 1, ref });
  // 変わった事を知らせる。起動し直していない
  assert.deepEqual(seen, [{ reason: "updated", name: "p1" }]);
  assert.equal(launchCount(), before.launches);
  assert.deepEqual(ops, before.ops);
  assert.equal(mgr.list()[0]!.state, before.state);
  assert.ok(!logs.join("\n").includes(SECRET));
  // 2 度目は断る（もうローカル git でない）。接続の先には何も作らない
  await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "again" }), "layout_conflict");
  assert.equal(c.calls.length, 2);
});

test("publishRepository: private: false は公開で作る", async () => {
  const { mgr, c } = setup();
  await mgr.create({ name: "p1", start: false });
  await mgr.publishRepository({ name: "p1", connection: "c1", owner: "me", repoName: "pub", private: false });
  assert.equal(c.calls[0], "create:c1:me/pub:public");
});

test("publishRepository: 前提を満たさなければ、接続の先に何も作らずに断る", async () => {
  const old = { name: "old1", conversation: true, path: join(dir, "old"), permissionMode: "auto", createdAt: "2026-01-01T00:00:00.000Z" };
  mkdirSync(old.path, { recursive: true });
  writeFileSync(join(dir, "sessions.json"), JSON.stringify([old]));
  const { mgr, c } = setup();
  await mgr.restore();
  await mgr.create({ name: "p1", start: false });
  const path = join(dir, "ws", "p1");
  const input = { name: "p1", connection: "c1", owner: "org1", repoName: "app" };
  // session が無い（RepoError ではない）
  await assert.rejects(mgr.publishRepository({ ...input, name: "none" }), (e: unknown) => !(e instanceof RepoError) && /未定義の session: none/.test((e as Error).message));
  // リポジトリの定義が無い記録（この仕組みの前の session）
  await refuses(mgr.publishRepository({ ...input, name: "old1" }), "layout_conflict");
  // 接続が無い・接続し直しが要る
  await refuses(mgr.publishRepository({ ...input, connection: "nope" }), "no_connection");
  await refuses(mgr.publishRepository({ ...input, connection: "c2" }), "needs_reauth");
  // 置き場に既に remote が付いている（cap が自分で付けた）
  git(join(path, "repo"), ["remote", "add", "mine", "https://example.invalid/x.git"]);
  await refuses(mgr.publishRepository(input), "layout_conflict");
  git(join(path, "repo"), ["remote", "remove", "mine"]);
  assert.deepEqual(c.calls, []);
  assertStillLocal(mgr, "p1", path);
  // 既にリモートに在る session
  await mgr.create({ name: "p2", start: false, repository: { mode: "new", connection: "c1", owner: "org1", name: "first" } });
  const n = c.calls.length;
  await refuses(mgr.publishRepository({ ...input, name: "p2" }), "layout_conflict");
  assert.equal(c.calls.length, n);
  // 接続の台帳が無い center
  const bare = setup({ repoConnections: undefined });
  await bare.mgr.restore();
  await refuses(bare.mgr.publishRepository({ ...input, name: "old1", connection: "c1" }), "layout_conflict");
});

test("publishRepository: 同じ名前が在って作れなければ exists。記録も置き場も変わらず、「残っている」とは言わない", async () => {
  const { mgr, c } = setup();
  await mgr.create({ name: "p1", start: false });
  mkdirSync(join(dir, "remotes", "org1"), { recursive: true });
  git(dir, ["init", "--quiet", "--bare", c.urlOf({ owner: "org1", name: "app" })]);
  const e = await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }), "exists");
  assert.doesNotMatch(e.message, /作成済み/);
  assert.deepEqual(c.calls, ["create:c1:org1/app:private"]);
  assertStillLocal(mgr, "p1", join(dir, "ws", "p1"));
});

test("publishRepository: 作った後で送れなければ、記録はローカル git のまま。文に「作成済みで、残っている」が入る", async () => {
  const { mgr, c, seen } = setup();
  await mgr.create({ name: "p1", start: false });
  const path = join(dir, "ws", "p1");
  commitIn(path);
  seen.length = 0;
  // 作った直後に、先へ別の commit が入る（空でなくなる → 送れない）
  c.hooks.afterCreate = (url) => {
    const blob = git(url, ["hash-object", "-w", "--stdin"], "other\n");
    const tree = git(url, ["mktree"], `100644 blob ${blob}\tOTHER.md\n`);
    git(url, ["update-ref", "refs/heads/main", git(url, ["commit-tree", tree, "-m", "other"])]);
  };
  const e = await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }), "failed");
  assert.match(e.message, REMAINS);
  assert.match(e.message, /空でない/);
  assert.ok(!e.message.includes(SECRET));
  assert.equal(c.disposed(), 1);
  assertStillLocal(mgr, "p1", path);
  assert.deepEqual(seen, []);
  // 先は残っている（消す口は無い）。同じ名前でやり直すと exists
  assert.ok(existsSync(c.urlOf({ owner: "org1", name: "app" })));
  await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }), "exists");
  // 別の名前でやり直せる
  delete c.hooks.afterCreate;
  const r = await mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app2" });
  assert.deepEqual(r.repository?.ref, { kind: "gitea", connection: "c1", owner: "org1", name: "app2" });
});

test("publishRepository: 作った後で認証を取れなければ、code はそのまま（想定外の Error は failed で文を出さない）。「残っている」が入る", async () => {
  const { mgr, c } = setup();
  await mgr.create({ name: "p1", start: false });
  const path = join(dir, "ws", "p1");
  c.hooks.gitAuth = async () => {
    throw new RepoError("needs_reauth", "接続し直しが要る: gitea.example / me");
  };
  const e = await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }), "needs_reauth");
  assert.match(e.message, /接続し直しが要る: gitea\.example \/ me。/);
  assert.match(e.message, REMAINS);
  assertStillLocal(mgr, "p1", path);
  c.hooks.gitAuth = async () => {
    throw new Error(`boom ${SECRET}`);
  };
  const e2 = await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app-b" }), "failed");
  assert.ok(!e2.message.includes(SECRET));
  assert.match(e2.message, /接続の先のリポジトリ org1\/app-b は作成済みで、残っている/);
  assertStillLocal(mgr, "p1", path);
});

test("publishRepository: 送った後に記録を保存できなければ、置き場の remote を外して記録と揃える。文に「残っている」が入る", async () => {
  const { mgr, c, seen } = setup();
  await mgr.create({ name: "p1", start: false });
  const path = join(dir, "ws", "p1");
  const oid = commitIn(path);
  seen.length = 0;
  // 記録の file の場所を dir にして、保存を失敗させる
  renameSync(join(dir, "sessions.json"), join(dir, "sessions.json.keep"));
  mkdirSync(join(dir, "sessions.json"));
  const e = await refuses(mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }), "failed");
  assert.match(e.message, /状態ファイルに保存できない/);
  assert.match(e.message, /置き場の remote は外した/);
  assert.match(e.message, REMAINS);
  rmSync(join(dir, "sessions.json"), { recursive: true });
  renameSync(join(dir, "sessions.json.keep"), join(dir, "sessions.json"));
  // 先には届いている。置き場・記録・一覧はローカル git のまま
  assert.equal(git(c.urlOf({ owner: "org1", name: "app" }), ["rev-parse", "refs/heads/main"]), oid);
  assertStillLocal(mgr, "p1", path);
  assert.doesNotMatch(readFileSync(join(path, "repo", ".bare", "config"), "utf8"), /\[remote|\[branch/);
  assert.deepEqual(seen, []);
  assert.equal(c.disposed(), 1);
});

test("publishRepository: 付け替えの間、同じ session の削除は待つ（途中に割り込まない）", async () => {
  const { mgr, c } = setup();
  await mgr.create({ name: "p1", start: false });
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  c.hooks.afterCreate = async () => {
    order.push("created");
    await gate;
  };
  const pub = mgr.publishRepository({ name: "p1", connection: "c1", owner: "org1", repoName: "app" }).then((r) => (order.push("published"), r));
  await new Promise((r) => setTimeout(r, 200));
  const del = mgr.delete("p1").then(() => order.push("deleted"));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(order, ["created"]);
  release();
  const r = await pub;
  await del;
  assert.deepEqual(order, ["created", "published", "deleted"]);
  assert.equal(r.repository?.ref.kind, "gitea");
});

// --- 口（MCP の道具・GraphQL）。service は偽物 ---

const info = (name: string, extra: Record<string, unknown> = {}) => ({
  name, path: `/w/${name}`, state: "stopped", sleeping: false, pid: null, sessionUrl: null, startedAt: null, source: "session", contextUsage: null,
  activity: "unknown", activityAt: null, background: { subagents: 0, tasks: 0 }, backgroundKnown: true, remote: { running: 0, waitingReply: 0 }, inputLocked: false,
  instructions: false, auth: "ok", loginUrl: null, loginError: null, agent: "claude", agentId: "claude", agentName: "claude", model: null, capabilities: null,
  ...extra,
});
const REF = { kind: "gitea", connection: "c1", owner: "org1", name: "app" };

test("session_repository_publish（MCP の道具）: 入力を publishRepository に渡し、更新後の session を返す。断りは { error, code }。秘密の値の項目は無い", async () => {
  const calls: Record<string, unknown>[] = [];
  let fail: Error | undefined;
  const sessions = {
    list: () => [],
    publishRepository: async (i: Record<string, unknown>) => {
      calls.push(i);
      if (fail) throw fail;
      return info(String(i.name), { repository: { layout: 1, ref: REF } });
    },
  };
  const server = new McpServer({ name: "t", version: "0" });
  registerTools(server, { supervisor: { list: () => [] } as never, sessions: sessions as never, remotes: {} as never });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const text = (r: unknown): string => (r as { content: { text: string }[] }).content[0]!.text;

  const tool = (await client.listTools()).tools.find((x) => x.name === "session_repository_publish");
  assert.ok(tool);
  assert.deepEqual(Object.keys((tool.inputSchema as { properties: Record<string, unknown> }).properties).sort(), ["connection", "name", "owner", "private", "repoName"]);
  assert.deepEqual([...((tool.inputSchema as { required?: string[] }).required ?? [])].sort(), ["connection", "name", "owner", "repoName"]);
  assert.doesNotMatch(JSON.stringify(tool.inputSchema), /password|token|otp|secret/i);

  const ok = await client.callTool({ name: "session_repository_publish", arguments: { name: "p1", connection: "c1", owner: "org1", repoName: "app" } });
  assert.notEqual(ok.isError, true);
  assert.deepEqual((JSON.parse(text(ok)) as { repository: unknown }).repository, { layout: 1, ref: REF });
  assert.deepEqual(calls, [{ name: "p1", connection: "c1", owner: "org1", repoName: "app" }]);
  await client.callTool({ name: "session_repository_publish", arguments: { name: "p1", connection: "c1", owner: "org1", repoName: "app", private: false } });
  assert.equal(calls[1]!.private, false);

  fail = new RepoError("failed", "git push に失敗: x。接続の先のリポジトリ org1/app は作成済みで、残っている（要らなければ接続の先で消す）");
  const ng = await client.callTool({ name: "session_repository_publish", arguments: { name: "p1", connection: "c1", owner: "org1", repoName: "app" } });
  assert.equal(ng.isError, true);
  assert.deepEqual(JSON.parse(text(ng)), { error: fail.message, code: "failed" });
  fail = new Error("未定義の session: p1");
  const ng2 = await client.callTool({ name: "session_repository_publish", arguments: { name: "p1", connection: "c1", owner: "org1", repoName: "app" } });
  assert.equal(ng2.isError, true);
  assert.deepEqual(JSON.parse(text(ng2)), { error: "未定義の session: p1" });
  await client.close();
});

test("publishSessionRepository（GraphQL）: 入力を publishRepository に渡し、Session を返す。断りは OPERATION_FAILED + extensions.repoCode。形の違う入力は BAD_USER_INPUT", async () => {
  const calls: Record<string, unknown>[] = [];
  let fail: Error | undefined;
  const services = {
    sessions: {
      publishRepository: async (i: Record<string, unknown>) => {
        calls.push(i);
        if (fail) throw fail;
        return info(String(i.name), { repository: { layout: 1, ref: REF } });
      },
    },
    log: () => {},
  };
  const schema = buildSchema();
  const call = async (source: string) => {
    const r = await graphql({ schema, source, contextValue: { services } });
    return { data: r.data as Record<string, any> | null | undefined, errors: r.errors?.map((e) => ({ message: e.message, extensions: e.extensions as Record<string, unknown> })) };
  };
  const FIELDS = "name path repository { layout ref { kind connection owner name } }";

  const r = await call(`mutation{ publishSessionRepository(name:"p1", connection:"c1", owner:"org1", repoName:"app", private:null){ ${FIELDS} } }`);
  assert.equal(r.errors, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(r.data!.publishSessionRepository)), { name: "p1", path: "/w/p1", repository: { layout: 1, ref: REF } });
  assert.deepEqual(calls, [{ name: "p1", connection: "c1", owner: "org1", repoName: "app" }]);
  await call(`mutation{ publishSessionRepository(name:"p1", connection:"c1", owner:"org1", repoName:"app", private:false){ name } }`);
  assert.deepEqual(calls[1], { name: "p1", connection: "c1", owner: "org1", repoName: "app", private: false });

  for (const bad of [`name:"bad name", connection:"c1", owner:"o", repoName:"r"`, `name:"p1", connection:"", owner:"o", repoName:"r"`, `name:"p1", connection:"c1", owner:"o", repoName:""`]) {
    const b = await call(`mutation{ publishSessionRepository(${bad}){ name } }`);
    assert.equal(b.errors?.[0]?.extensions.code, "BAD_USER_INPUT", bad);
  }
  assert.equal(calls.length, 2);

  fail = new RepoError("layout_conflict", "リポジトリは既に gitea に在る: p1");
  const ng = await call(`mutation{ publishSessionRepository(name:"p1", connection:"c1", owner:"org1", repoName:"app"){ name } }`);
  assert.equal(ng.errors?.[0]?.message, "リポジトリは既に gitea に在る: p1");
  assert.equal(ng.errors?.[0]?.extensions.code, "OPERATION_FAILED");
  assert.equal(ng.errors?.[0]?.extensions.repoCode, "layout_conflict");
  fail = new Error("未定義の session: p1");
  const ng2 = await call(`mutation{ publishSessionRepository(name:"p1", connection:"c1", owner:"org1", repoName:"app"){ name } }`);
  assert.equal(ng2.errors?.[0]?.extensions.code, "OPERATION_FAILED");
  assert.equal("repoCode" in (ng2.errors?.[0]?.extensions ?? {}), false);
});
