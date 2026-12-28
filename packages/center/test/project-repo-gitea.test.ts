// プロジェクトのリポジトリの Gitea 接続（#226）。偽の Gitea（test/helpers/fake-gitea.ts）と、本物の git で確かめる。
// 値はどれも偽物（fake-… の形）。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { graphql } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildSchema } from "../src/graphql/schema.js";
import { RepoError, type RepoErrorCode } from "../src/project-repo/contract.js";
import { createRepoConnectionStore, REPO_CONNECTIONS_FILE } from "../src/project-repo/connections.js";
import { GITEA_TOKEN_PREFIX, GIT_PASSWORD_ENV, GIT_USERNAME_ENV, normalizeGiteaBaseUrl } from "../src/project-repo/gitea.js";
import { createRepoService, type RepoService } from "../src/project-repo/service.js";
import { registerTools } from "../src/tools.js";
import { startFakeGitea, type FakeGitea } from "./helpers/fake-gitea.js";
import { testTmp } from "./helpers/test-tmp.js";

const run = promisify(execFile);
const PASSWORD = "fake-password-Alice-0001";
const OTP = "654321";

let root: string;
let gitea: FakeGitea;
const logs: string[] = [];
let dirSeq = 0;

before(async () => {
  root = mkdtempSync(join(testTmp(), "repo-gitea-"));
  gitea = await startFakeGitea();
});
after(async () => {
  // port を開けず before が落ちた時も、一時 dir は消す
  await (gitea as FakeGitea | undefined)?.close();
  rmSync(root, { recursive: true, force: true });
});

/** 偽の Gitea を初期の状態に戻し、新しい状態 dir の service を作る。 */
function fresh(): { svc: RepoService; dir: string } {
  gitea.requests.length = 0;
  gitea.tokens.length = 0;
  gitea.repos.length = 0;
  gitea.users = { alice: { password: PASSWORD } };
  gitea.orgs = {};
  Object.assign(gitea.opts, { version: "28.5.0", legacy: false, basicDisabled: false, versionMode: "ok", refuseDelete: false, failUser: false, maxPage: 50, gitDirs: {} });
  logs.length = 0;
  const dir = join(root, `state-${++dirSeq}`);
  mkdirSync(dir, { recursive: true });
  return { svc: service(dir), dir };
}
const service = (dir: string): RepoService => createRepoService({ stateDir: dir, log: (m) => logs.push(m), timeoutMs: 5000 });
const connect = (svc: RepoService, over: Partial<{ baseUrl: string; username: string; password: string; otp: string }> = {}) =>
  svc.connectGitea({ baseUrl: gitea.url, username: "alice", password: PASSWORD, ...over }).then((r) => r.connection);

/** RepoError の code を確かめ、文を返す。 */
async function rejectsWith(p: Promise<unknown>, code: RepoErrorCode): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof RepoError, `RepoError でない: ${String(e)}`);
    assert.equal(e.code, code, e.message);
    return e.message;
  }
  assert.fail(`投げなかった（期待: ${code}）`);
}

/** 文字列に秘密の値（password・OTP・発行済みの token）が無い事。 */
function assertNoSecret(text: string, label: string): void {
  for (const s of [PASSWORD, OTP, ...gitea.tokens.map((t) => t.sha1)]) assert.ok(!text.includes(s), `${label} に秘密の値が出ている`);
  assert.ok(!text.includes(Buffer.from(`alice:${PASSWORD}`).toString("base64")), `${label} に Basic の値が出ている`);
}

test("URL を整える: http / https だけ。認証情報・query・fragment は断る。sub path は残し、末尾の / は落とす", () => {
  assert.equal(normalizeGiteaBaseUrl(" https://Git.Example.com/ "), "https://git.example.com");
  assert.equal(normalizeGiteaBaseUrl("https://git.example.com:443/gitea//"), "https://git.example.com/gitea");
  assert.equal(normalizeGiteaBaseUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  for (const bad of ["git.example.com", "ssh://git.example.com", "file:///etc", "https://u:fake-pw@git.example.com", "https://git.example.com/?a=1", "https://git.example.com/#x", ""]) {
    assert.throws(() => normalizeGiteaBaseUrl(bad), (e: unknown) => e instanceof RepoError && e.code === "failed" && !e.message.includes("fake-pw"), bad);
  }
});

test("接続: Basic で token を作る（scope 3 つ・名前は bantou-<乱数>）。password は保存せず、返す物・log・file の外に秘密の値を出さない", async () => {
  const { svc, dir } = fresh();
  gitea.orgs = { team: { alice: true }, readonly: { alice: false }, other: { bob: true } };
  const info = await connect(svc, { baseUrl: `${gitea.url}/` });

  const create = gitea.requests.find((r) => r.method === "POST" && r.path === "/api/v1/users/alice/tokens");
  assert.ok(create);
  assert.equal(create.headers.authorization, `Basic ${Buffer.from(`alice:${PASSWORD}`).toString("base64")}`);
  assert.equal(create.headers["x-gitea-otp"], undefined);
  const body = JSON.parse(create.body) as { name: string; scopes: string[] };
  assert.deepEqual(body.scopes, ["write:user", "write:organization", "write:repository"]);
  assert.match(body.name, new RegExp(`^${GITEA_TOKEN_PREFIX}[0-9a-f]{12}$`));
  // password を送るのは token の作成の 1 回だけ
  assert.equal(gitea.requests.filter((r) => String(r.headers.authorization ?? "").startsWith("Basic ")).length, 1);

  assert.deepEqual(info, { id: info.id, kind: "gitea", label: `alice@${gitea.host}`, baseUrl: gitea.url, owners: ["alice", "team"], state: "ok" });
  assert.match(info.id, /^gitea-[0-9a-f]{12}$/);
  assert.deepEqual(svc.list(), [info]);
  assertNoSecret(JSON.stringify(svc.list()), "一覧");
  assertNoSecret(logs.join("\n"), "log");

  // 保存: mode 0600。token は file に在り、password は無い
  const file = join(dir, REPO_CONNECTIONS_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const saved = readFileSync(file, "utf8");
  assert.ok(saved.includes(gitea.tokens[0].sha1));
  assert.ok(!saved.includes(PASSWORD));
  // 読み直し（center の再起動）でも同じ接続が使える
  const again = service(dir);
  assert.deepEqual(again.list(), [info]);
  assert.deepEqual(await again.listRepos(info.id), []);
});

test("接続: OTP は X-Gitea-OTP で 1 回だけ送る", async () => {
  const { svc } = fresh();
  gitea.users.alice.otp = OTP;
  const info = await connect(svc, { otp: ` ${OTP} ` });
  assert.equal(info.state, "ok");
  const withOtp = gitea.requests.filter((r) => r.headers["x-gitea-otp"] !== undefined);
  assert.equal(withOtp.length, 1);
  assert.equal(withOtp[0].headers["x-gitea-otp"], OTP);
  assertNoSecret(JSON.stringify(info) + logs.join("\n"), "返す物・log");
});

// 接続できない時の理由（秘密の値を含めない）。bun の node:test は入れ子の test を持たないので、1 件ずつ並べる
{
  const cases: { name: string; setup: () => void; over?: Parameters<typeof connect>[1]; code: RepoErrorCode; match: RegExp }[] = [
    { name: "password が違う（v28.5.0 の文）", setup: () => {}, over: { password: "fake-wrong-password" }, code: "forbidden", match: /ID かパスワードが違う.*TOTP.*SSO/ },
    { name: "password が違う（v1.22.6 の文）", setup: () => { gitea.opts.legacy = true; gitea.opts.version = "1.22.6"; }, over: { password: "fake-wrong-password" }, code: "forbidden", match: /ID かパスワードが違う/ },
    { name: "TOTP が要るのにコードが無い（v1.22.6）", setup: () => { gitea.opts.legacy = true; gitea.users.alice.otp = OTP; }, code: "forbidden", match: /2 要素認証（TOTP）を使っている。6 桁のコードも入れる/ },
    { name: "TOTP のコードが違う（v1.22.6）", setup: () => { gitea.opts.legacy = true; gitea.users.alice.otp = OTP; }, over: { otp: "000000" }, code: "forbidden", match: /コードが違う/ },
    { name: "TOTP が要るのにコードが無い（v28.5.0 は password の違いと見分けられない）", setup: () => { gitea.users.alice.otp = OTP; }, code: "forbidden", match: /6 桁のコードも要る/ },
    { name: "TOTP のコードが違う（v28.5.0）", setup: () => { gitea.users.alice.otp = OTP; }, over: { otp: "000000" }, code: "forbidden", match: /ID・パスワード・2 要素認証のコードのどれかが違う/ },
    { name: "security key・passkey の account（v28.5.0）", setup: () => { gitea.users.alice.webauthn = true; }, code: "forbidden", match: /security key・passkey/ },
    { name: "security key・passkey の account（v1.22.6）", setup: () => { gitea.opts.legacy = true; gitea.users.alice.webauthn = true; }, code: "forbidden", match: /security key・passkey/ },
    { name: "password での API の認証を止めた設置", setup: () => { gitea.opts.basicDisabled = true; }, code: "forbidden", match: /password での API の認証を止めている/ },
    { name: "利用者が居ない", setup: () => { gitea.opts.basicDisabled = true; }, over: { username: "nobody" }, code: "failed", match: /利用者が居ない/ },
    { name: "ID がメールアドレス", setup: () => {}, over: { username: "alice@example.invalid" }, code: "failed", match: /利用者名で入れる/ },
    { name: "password が空", setup: () => {}, over: { password: "" }, code: "failed", match: /パスワードが空/ },
    { name: "Gitea でない", setup: () => { gitea.opts.versionMode = "html"; }, code: "failed", match: /Gitea ではない/ },
    { name: "別の場所へ転送される", setup: () => { gitea.opts.versionMode = "redirect"; }, code: "failed", match: /転送される/ },
    { name: "古い Gitea", setup: () => { gitea.opts.version = "1.19.4"; }, code: "failed", match: /古い（1\.19\.4）。1\.20 以上/ },
    { name: "URL の形でない", setup: () => {}, over: { baseUrl: "not a url" }, code: "failed", match: /URL の形でない/ },
    { name: "http / https でない", setup: () => {}, over: { baseUrl: "ftp://127.0.0.1/" }, code: "failed", match: /http か https だけ/ },
  ];
  for (const c of cases) {
    test(`接続できない理由: ${c.name}`, async () => {
      const { svc } = fresh();
      c.setup();
      const message = await rejectsWith(connect(svc, c.over), c.code);
      assert.match(message, c.match);
      assertNoSecret(`${message}\n${logs.join("\n")}`, "理由・log");
      for (const s of ["fake-wrong-password", "000000"]) assert.ok(!message.includes(s), "入力値が理由に出ている");
      assert.deepEqual(svc.list(), []);
      assert.equal(gitea.tokens.length, 0);
    });
  }
  test("接続できない理由: 届かない（閉じた port）", async () => {
    const { svc } = fresh();
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", () => r()));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const message = await rejectsWith(connect(svc, { baseUrl: `http://127.0.0.1:${port}` }), "failed");
    assert.match(message, /Gitea に届かない（127\.0\.0\.1:\d+）/);
    assertNoSecret(message, "理由");
  });
  test("接続: ログインしないと版を見せない設置は、版を確かめずに進む", async () => {
    const { svc } = fresh();
    gitea.opts.versionMode = "signin";
    assert.equal((await connect(svc)).state, "ok");
  });
}

test("接続: token を作った後で失敗したら、作りかけの token を Gitea の側から消す（password は送り直さない）", async () => {
  const { svc } = fresh();
  gitea.opts.failUser = true;
  await rejectsWith(connect(svc), "failed");
  assert.equal(gitea.tokens.length, 0);
  assert.deepEqual(svc.list(), []);
  assert.equal(gitea.requests.filter((r) => r.headers.authorization === `Basic ${Buffer.from(`alice:${PASSWORD}`).toString("base64")}`).length, 1);
});

test("同じ設置・同じ利用者を接続し直すと、id を保って token を差し替え、前の token を Gitea の側から消す", async () => {
  const { svc } = fresh();
  const first = await connect(svc);
  const firstToken = gitea.tokens[0].sha1;
  const second = await connect(svc);
  assert.equal(second.id, first.id);
  assert.equal(svc.list().length, 1);
  assert.equal(gitea.tokens.length, 1);
  assert.notEqual(gitea.tokens[0].sha1, firstToken);
  assert.deepEqual(await svc.listRepos(first.id), []);

  // 前の token を消せない時: 接続し直しは成功し、残った token の名前を結果に入れる
  const stale = gitea.tokens[0].name;
  gitea.opts.refuseDelete = true;
  const third = await svc.connectGitea({ baseUrl: gitea.url, username: "alice", password: PASSWORD });
  assert.equal(third.connection.id, first.id);
  assert.equal(third.connection.state, "ok");
  assert.equal(third.remainingToken, stale);
  assert.ok(third.message?.includes(stale));
  assertNoSecret(JSON.stringify(third), "接続の結果");
  assert.equal(svc.list().length, 1);
  // 消せた時は remainingToken・message が無い
  gitea.opts.refuseDelete = false;
  assert.deepEqual(Object.keys(await svc.connectGitea({ baseUrl: gitea.url, username: "alice", password: PASSWORD })), ["connection"]);
});

test("一覧: 利用者の物と org の物を、頁を最後まで読んで返す（server が 1 頁の件数を下げても取りこぼさない）。空のリポジトリは defaultBranch が null", async () => {
  const { svc } = fresh();
  gitea.opts.maxPage = 2;
  gitea.orgs = { o1: { alice: true }, o2: { alice: true }, o3: { alice: false }, o4: { alice: true }, o5: { alice: true }, zz: { bob: true } };
  for (let i = 1; i <= 7; i++) gitea.repos.push({ owner: "alice", name: `mine-${i}`, private: i % 2 === 0, empty: false, default_branch: "main" });
  for (let i = 1; i <= 3; i++) gitea.repos.push({ owner: "o3", name: `team-${i}`, private: true, empty: false, default_branch: "develop" });
  gitea.repos.push({ owner: "o5", name: "blank", private: false, empty: true, default_branch: "main" });
  gitea.repos.push({ owner: "zz", name: "hidden", private: true, empty: false, default_branch: "main" });
  const info = await connect(svc);
  assert.deepEqual(info.owners, ["alice", "o1", "o2", "o4", "o5"]);
  const repos = await svc.listRepos(info.id);
  assert.equal(repos.length, 11);
  assert.deepEqual(repos.find((r) => r.name === "mine-2"), { owner: "alice", name: "mine-2", private: true, defaultBranch: "main" });
  assert.deepEqual(repos.find((r) => r.name === "team-3"), { owner: "o3", name: "team-3", private: true, defaultBranch: "develop" });
  assert.deepEqual(repos.find((r) => r.name === "blank"), { owner: "o5", name: "blank", private: false, defaultBranch: null });
  assert.ok(!repos.some((r) => r.name === "hidden"));
  assertNoSecret(JSON.stringify(repos), "一覧");
});

test("新規作成: 利用者は /user/repos、org は /orgs/<org>/repos。同じ名前は exists、作れない org は forbidden", async () => {
  const { svc } = fresh();
  gitea.orgs = { team: { alice: true }, readonly: { alice: false } };
  const info = await connect(svc);
  const provider = svc.connections.provider("gitea");
  assert.ok(provider);
  gitea.requests.length = 0;

  assert.deepEqual(await provider.createRepo(info.id, { owner: "Alice", name: "app", private: true }), { owner: "alice", name: "app", private: true, defaultBranch: null });
  assert.deepEqual(await provider.createRepo(info.id, { owner: "team", name: "svc", private: false }), { owner: "team", name: "svc", private: false, defaultBranch: null });
  const posts = gitea.requests.filter((r) => r.method === "POST");
  assert.deepEqual(posts.map((r) => r.path), ["/api/v1/user/repos", "/api/v1/orgs/team/repos"]);
  assert.deepEqual(JSON.parse(posts[0].body), { name: "app", private: true, auto_init: false });
  assert.equal(posts[0].headers.authorization, `token ${gitea.tokens[0].sha1}`);

  await rejectsWith(provider.createRepo(info.id, { owner: "alice", name: "APP", private: true }), "exists");
  await rejectsWith(provider.createRepo(info.id, { owner: "team", name: "svc", private: true }), "exists");
  assertNoSecret(await rejectsWith(provider.createRepo(info.id, { owner: "readonly", name: "x", private: true }), "forbidden"), "理由");
  await rejectsWith(provider.createRepo(info.id, { owner: "nowhere", name: "x", private: true }), "not_found");
  await rejectsWith(provider.createRepo(info.id, { owner: "alice", name: "a/b", private: true }), "failed");
  await rejectsWith(provider.createRepo(info.id, { owner: "../x", name: "a", private: true }), "failed");
  await rejectsWith(provider.createRepo("gitea-none", { owner: "alice", name: "a", private: true }), "no_connection");
});

test("401: 接続し直しが要る状態にして保存する。以後は Gitea に聞かずに needs_reauth。接続し直すと同じ id で ok に戻る", async () => {
  const { svc, dir } = fresh();
  const info = await connect(svc);
  gitea.tokens.length = 0; // Gitea の側で token が消された
  assertNoSecret(await rejectsWith(svc.listRepos(info.id), "needs_reauth"), "理由");
  assert.equal(svc.list()[0].state, "needs-reauth");
  assert.ok(svc.list()[0].reason);
  // 保存されている（読み直しても同じ）
  const again = service(dir);
  assert.equal(again.list()[0].state, "needs-reauth");
  gitea.requests.length = 0;
  const provider = again.connections.provider("gitea");
  assert.ok(provider);
  await rejectsWith(again.listRepos(info.id), "needs_reauth");
  await rejectsWith(provider.createRepo(info.id, { owner: "alice", name: "a", private: true }), "needs_reauth");
  await rejectsWith(provider.gitAuth(info.id, { owner: "alice", name: "a" }), "needs_reauth");
  assert.equal(gitea.requests.length, 0);

  const back = await connect(again);
  assert.equal(back.id, info.id);
  assert.deepEqual(again.list(), [{ ...back, state: "ok" }]);
  assert.equal(again.list()[0].reason, undefined);
  assert.deepEqual(await again.listRepos(info.id), []);
});

test("切断: Gitea の側の token も消す（password 無し）。消せない時は接続だけ外し、残った token の名前を返す", async () => {
  const { svc, dir } = fresh();
  const a = await connect(svc);
  const name = gitea.tokens[0].name;
  gitea.requests.length = 0;
  assert.deepEqual(await svc.disconnect(a.id), { id: a.id, removed: true, remoteToken: "deleted", tokenName: name });
  assert.equal(gitea.tokens.length, 0);
  assert.deepEqual(svc.list(), []);
  assert.ok(!readFileSync(join(dir, REPO_CONNECTIONS_FILE), "utf8").includes("fa4e"));
  // 削除は Basic の password の欄に token（password は送らない）
  assertNoSecret(JSON.stringify(gitea.requests.map((r) => r.headers.authorization)), "切断の要求");

  const b = await connect(svc);
  const name2 = gitea.tokens[0].name;
  gitea.opts.refuseDelete = true;
  const r = await svc.disconnect(b.id);
  assert.equal(r.remoteToken, "remains");
  assert.equal(r.tokenName, name2);
  assert.ok(r.message?.includes(name2));
  assertNoSecret(JSON.stringify(r), "切断の結果");
  assert.deepEqual(svc.list(), []);

  await rejectsWith(svc.disconnect(b.id), "no_connection");
  await rejectsWith(svc.listRepos(b.id), "no_connection");
});

test("台帳: 壊れた file は上書きしない。広い権限は狭める。種類の無い provider は undefined", async () => {
  const dir = join(root, `state-${++dirSeq}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, REPO_CONNECTIONS_FILE);
  writeFileSync(file, "{ broken", { mode: 0o644 });
  const problems: string[] = [];
  const store = createRepoConnectionStore(dir, (m) => problems.push(m));
  assert.deepEqual(store.list(), []);
  assert.equal(problems.length, 1);
  assert.throws(() => store.put({ id: "gitea-x", kind: "gitea", label: "l", baseUrl: "http://127.0.0.1:1", owners: [], state: "ok" }, { token: "fake-token" }), (e: unknown) => e instanceof RepoError && e.code === "failed");
  assert.equal(readFileSync(file, "utf8"), "{ broken");
  assert.equal(statSync(file).mode & 0o777, 0o600);

  const dir2 = join(root, `state-${++dirSeq}`);
  const s2 = createRepoConnectionStore(dir2);
  assert.equal(s2.provider("github"), undefined);
  assert.equal(s2.provider("gitea"), undefined);
  s2.put({ id: "gitea-x", kind: "gitea", label: "l", baseUrl: "http://127.0.0.1:1", owners: ["a"], state: "ok" }, { token: "fake-token" });
  chmodSync(join(dir2, REPO_CONNECTIONS_FILE), 0o644);
  s2.markNeedsReauth("gitea-x", "理由");
  assert.equal(statSync(join(dir2, REPO_CONNECTIONS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(s2.get("gitea-x"), { id: "gitea-x", kind: "gitea", label: "l", baseUrl: "http://127.0.0.1:1", owners: ["a"], state: "needs-reauth", reason: "理由" });
  assert.deepEqual(s2.secretOf("gitea-x"), { token: "fake-token" });
  assert.ok(!JSON.stringify(s2.list()).includes("fake-token"));
  await s2.remove("gitea-x");
  await s2.remove("gitea-x"); // 無い接続を外しても落ちない
  assert.deepEqual(createRepoConnectionStore(dir2).list(), []);
});

test("MCP の道具: 一覧・リポジトリの一覧・切断だけ（接続の追加は無い）。出力に秘密の値が無い", async () => {
  const { svc } = fresh();
  gitea.repos.push({ owner: "alice", name: "app", private: true, empty: false, default_branch: "main" });
  const info = await connect(svc);
  const server = new McpServer({ name: "t", version: "0" });
  registerTools(server, { supervisor: { list: () => [] } as never, sessions: { list: () => [] } as never, remotes: {} as never, repo: svc });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const text = (r: unknown): string => (r as { content: { text: string }[] }).content[0].text;

  const tools = (await client.listTools()).tools.filter((x) => x.name.startsWith("repo_"));
  assert.deepEqual(tools.map((x) => x.name).sort(), ["repo_connection_list", "repo_connection_remove", "repo_connection_repos"]);
  // password・otp を受ける道具は無い
  assert.ok(!JSON.stringify(tools.map((x) => x.inputSchema)).match(/password|otp/i));

  const list = text(await client.callTool({ name: "repo_connection_list", arguments: {} }));
  assert.deepEqual(JSON.parse(list), [info]);
  const repos = text(await client.callTool({ name: "repo_connection_repos", arguments: { connection: info.id } }));
  assert.deepEqual(JSON.parse(repos), [{ owner: "alice", name: "app", private: true, defaultBranch: "main" }]);
  const missing = await client.callTool({ name: "repo_connection_repos", arguments: { connection: "gitea-none" } });
  assert.equal(missing.isError, true);
  assert.equal((JSON.parse(text(missing)) as { code: string }).code, "no_connection");
  const removed = text(await client.callTool({ name: "repo_connection_remove", arguments: { id: info.id } }));
  assert.equal((JSON.parse(removed) as { remoteToken: string }).remoteToken, "deleted");
  assertNoSecret(list + repos + text(missing) + removed, "道具の出力");
  await client.close();
});

test("GraphQL: connectGitea・repoConnections・repoConnectionRepos・disconnectRepoConnection。応答に秘密の値が無く、失敗は repoCode つき", async () => {
  const { svc } = fresh();
  gitea.repos.push({ owner: "alice", name: "app", private: false, empty: true, default_branch: "main" });
  const schema = buildSchema();
  const seen: string[] = [];
  const exec = async (source: string, variableValues: Record<string, unknown> = {}, repo: RepoService | undefined = svc) => {
    const r = await graphql({ schema, source, variableValues, contextValue: { services: { ...(repo ? { repo } : {}), log: (m: string) => logs.push(m) }, launcher: false } });
    seen.push(JSON.stringify(r));
    return JSON.parse(JSON.stringify(r)) as { data?: Record<string, never>; errors?: { message: string; extensions?: Record<string, unknown> }[] };
  };
  const CONNECT = "mutation($u: String!, $n: String!, $p: String!, $o: String) { connectGitea(baseUrl: $u, username: $n, password: $p, otp: $o) { connection { id kind label baseUrl owners state reason } remainingToken message } }";

  const bad = await exec(CONNECT, { u: gitea.url, n: "alice", p: "fake-wrong-password" });
  assert.equal(bad.errors?.[0].extensions?.code, "OPERATION_FAILED");
  assert.equal(bad.errors?.[0].extensions?.repoCode, "forbidden");
  assert.ok(!JSON.stringify(bad).includes("fake-wrong-password"));

  const ok = await exec(CONNECT, { u: gitea.url, n: "alice", p: PASSWORD });
  assert.equal(ok.errors, undefined);
  const res = (ok.data as unknown as { connectGitea: { connection: { id: string }; remainingToken: string | null; message: string | null } }).connectGitea;
  assert.equal(res.remainingToken, null);
  assert.equal(res.message, null);
  const conn = res.connection;
  assert.deepEqual(conn, { id: conn.id, kind: "gitea", label: `alice@${gitea.host}`, baseUrl: gitea.url, owners: ["alice"], state: "ok", reason: null });

  const list = await exec("{ repoConnections { id kind state owners } }");
  assert.deepEqual(list.data, { repoConnections: [{ id: conn.id, kind: "gitea", state: "ok", owners: ["alice"] }] });
  const repos = await exec("query($c: String!) { repoConnectionRepos(connection: $c) { owner name private defaultBranch } }", { c: conn.id });
  assert.deepEqual(repos.data, { repoConnectionRepos: [{ owner: "alice", name: "app", private: false, defaultBranch: null }] });
  const none = await exec("query($c: String!) { repoConnectionRepos(connection: $c) { name } }", { c: "gitea-none" });
  assert.equal(none.errors?.[0].extensions?.repoCode, "no_connection");

  const gone = await exec("mutation($id: String!) { disconnectRepoConnection(id: $id) { id removed remoteToken tokenName message } }", { id: conn.id });
  assert.equal((gone.data as unknown as { disconnectRepoConnection: { remoteToken: string } }).disconnectRepoConnection.remoteToken, "deleted");

  // service の無い center: 一覧は空、他は理由つきで断る
  assert.deepEqual((await exec("{ repoConnections { id } }", {}, undefined)).data, { repoConnections: [] });
  // undefined を渡すと既定値（svc）になるので、service の無い context を直に作る
  const bare = await graphql({ schema, source: CONNECT, variableValues: { u: gitea.url, n: "alice", p: PASSWORD }, contextValue: { services: {}, launcher: false } });
  assert.equal(bare.errors?.[0].extensions?.repoCode, "failed");
  seen.push(JSON.stringify(bare));

  assertNoSecret(seen.join("\n") + logs.join("\n"), "GraphQL の応答・log");
});

test("gitAuth: URL に認証を入れず、その git の process の環境変数だけで渡す。取得した repo の設定にも利用者の credential helper にも残らない", async (t) => {
  try {
    await run("git", ["--version"]);
  } catch {
    t.skip("git が無い");
    return;
  }
  const { svc } = fresh();
  const info = await connect(svc);
  const token = gitea.tokens[0].sha1;
  const provider = svc.connections.provider("gitea");
  assert.ok(provider);
  const auth = await provider.gitAuth(info.id, { owner: "alice", name: "proj" });

  // 形
  assert.equal(auth.url, `${gitea.url}/alice/proj.git`);
  assert.deepEqual(Object.keys(auth.env).sort(), [GIT_PASSWORD_ENV, GIT_USERNAME_ENV, "GIT_ASKPASS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_VALUE_1", "GIT_TERMINAL_PROMPT"].sort());
  assert.equal(auth.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(auth.env.GIT_CONFIG_COUNT, "2");
  assert.deepEqual([auth.env.GIT_CONFIG_KEY_0, auth.env.GIT_CONFIG_VALUE_0], ["credential.helper", ""]);
  assert.equal(auth.env.GIT_CONFIG_KEY_1, `credential.${gitea.url}.helper`);
  assert.equal(auth.env[GIT_USERNAME_ENV], "alice");
  assert.equal(auth.env[GIT_PASSWORD_ENV], token);
  // token は環境変数 1 つにだけ在る（URL・git の設定の値・http.extraHeader には無い）
  for (const [k, v] of Object.entries(auth.env)) if (k !== GIT_PASSWORD_ENV) assert.ok(!v.includes(token), k);
  assert.ok(!JSON.stringify(auth.env).includes("extraHeader"));
  await rejectsWith(provider.gitAuth(info.id, { owner: "alice", name: "a b" }), "failed");

  // 本物の git で取得する。偽の Gitea が bare のリポジトリを静的に配る（Basic が無ければ 401）
  const work = join(root, "git");
  mkdirSync(work, { recursive: true });
  const home = join(work, "home");
  mkdirSync(home);
  const marker = join(work, "global-helper-called");
  const globalConfig = join(work, "gitconfig");
  // 利用者の設定の credential helper（OS の keychain の代わり）。呼ばれたら印を残す
  writeFileSync(globalConfig, `[credential]\n\thelper = "!f() { echo \\"$1\\" >> '${marker}'; }; f"\n[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n`);
  const baseEnv = { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (args: string[], cwd: string, env: Record<string, string> = {}) => run("git", args, { cwd, env: { ...baseEnv, ...env }, timeout: 30_000 });
  const src = join(work, "src");
  mkdirSync(src);
  await git(["init", "-q"], src);
  writeFileSync(join(src, "README.md"), "hello\n");
  await git(["add", "."], src);
  await git(["commit", "-q", "-m", "first"], src);
  const bare = join(work, "proj.git");
  await git(["clone", "-q", "--bare", src, bare], work);
  await git(["update-server-info"], bare);
  gitea.opts.gitDirs["alice/proj"] = bare;

  // helper の効き方（git 2.36 で、空の値が前の helper を消し、Gitea の host の helper だけが残る）
  const helpers = (await git(["config", "--get-urlmatch", "credential.helper", auth.url], work, auth.env)).stdout.trim();
  assert.equal(helpers, auth.env.GIT_CONFIG_VALUE_1);

  // 認証なしでは取れない（利用者の helper は呼ばれる = 印が効く事の確認）
  await assert.rejects(git(["clone", "-q", auth.url, join(work, "denied")], work));
  assert.ok(existsSync(marker));
  rmSync(marker);

  gitea.requests.length = 0;
  const dest = join(work, "cloned");
  await git(["clone", "-q", auth.url, dest], work, auth.env);
  assert.equal(readFileSync(join(dest, "README.md"), "utf8"), "hello\n");
  // 偽の Gitea は token を Basic で受けた
  assert.ok(gitea.requests.some((r) => r.headers.authorization === `Basic ${Buffer.from(`alice:${token}`).toString("base64")}`));
  // 取得した repo の設定・remote の URL に token が無い
  const config = readFileSync(join(dest, ".git", "config"), "utf8");
  assert.ok(!config.includes(token));
  assert.ok(!/credential|extraheader/i.test(config));
  assert.equal((await git(["remote", "get-url", "origin"], dest)).stdout.trim(), auth.url);
  // 利用者の credential helper は呼ばれていない（get も store も。token が OS の keychain に入らない）
  assert.ok(!existsSync(marker));
  // 取得した repo から、環境変数なしではもう取れない（認証が残っていない）
  await assert.rejects(git(["fetch", "-q", "origin"], dest));
  rmSync(marker, { force: true });

  // 別の host への要求には token を出さない（repo の設定で送り先を替えられても渡らない）
  const seen: (string | undefined)[] = [];
  const other = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(401, { "www-authenticate": 'Basic realm="x"' });
    res.end();
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
  const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/alice/proj.git`;
  await assert.rejects(git(["ls-remote", otherUrl], work, auth.env));
  await new Promise<void>((r) => { other.closeAllConnections?.(); other.close(() => r()); });
  assert.ok(seen.length > 0);
  assert.ok(seen.every((h) => h === undefined), "別の host に認証を送った");

  await auth.dispose();
});

test("継ぎ目: Gitea の provider の認証で、置き場（RepoLayout.cloneInto）が取得できる。置き場の設定に token が残らない", async (t) => {
  try {
    await run("git", ["--version"]);
  } catch {
    t.skip("git が無い");
    return;
  }
  const { createRepoLayout } = await import("../src/project-repo/layout.js");
  const { svc } = fresh();
  const info = await connect(svc);
  const token = gitea.tokens[0].sha1;
  const provider = svc.connections.provider("gitea");
  assert.ok(provider);

  const work = join(root, `seam-${(dirSeq += 1)}`);
  mkdirSync(work, { recursive: true });
  const env = { PATH: process.env.PATH ?? "", HOME: work, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const git = (args: string[], cwd: string) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, env, timeout: 30_000 });
  const src = join(work, "src");
  mkdirSync(src);
  await git(["init", "-q"], src);
  await git(["checkout", "-q", "-b", "main"], src);
  writeFileSync(join(src, "README.md"), "seam\n");
  await git(["add", "."], src);
  await git(["commit", "-q", "-m", "first"], src);
  const bare = join(work, "seam.git");
  await git(["clone", "-q", "--bare", src, bare], work);
  await git(["update-server-info"], bare);
  gitea.opts.gitDirs["alice/seam"] = bare;

  const project = join(work, "project");
  mkdirSync(project);
  gitea.requests.length = 0;
  // provider の認証（環境変数の credential helper）が、置き場の取得（clone と fetch）で消されずに効く
  await createRepoLayout().cloneInto(project, await provider.gitAuth(info.id, { owner: "alice", name: "seam" }));
  assert.equal(readFileSync(join(project, "repo", "main", "README.md"), "utf8"), "seam\n");
  assert.ok(gitea.requests.some((r) => r.headers.authorization === `Basic ${Buffer.from(`alice:${token}`).toString("base64")}`));
  const config = readFileSync(join(project, "repo", ".bare", "config"), "utf8");
  assert.ok(!config.includes(token));
  assert.ok(!/credential|extraheader/i.test(config));
});
