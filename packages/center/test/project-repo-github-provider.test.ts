// GitHub の接続（#225）: installation の見分けと RepoProvider（一覧・新規作成・断りの対応）。偽の fetch で確かめる（GitHub へは繋がない）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { RepoError } from "../src/project-repo/contract.js";
import {
  assertAcceptableInstallation,
  createGithubProvider,
  githubInstallUrl,
  listGithubInstallations,
  type GithubProviderOptions,
} from "../src/project-repo/github/index.js";
import { fakeGithub, json, leaks, type FakeGithub } from "./helpers/fake-github.js";

const TOKEN = "ghu_AAAAaccessTOKEN0000000000000000000001";
const APP = { clientId: "Iv1.testclient", appSlug: "bantou-test" };

async function rejectsRepo(p: Promise<unknown>, code: string): Promise<RepoError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof RepoError, `RepoError でない: ${String(e)}`);
    assert.equal(e.code, code);
    assert.deepEqual(leaks([e.message, e.stack ?? ""], [TOKEN]), []);
    return e;
  }
  assert.fail(`投げなかった（${code} を期待）`);
}

const provider = (gh: FakeGithub, over: Partial<GithubProviderOptions> = {}) =>
  createGithubProvider({
    ...APP,
    fetch: gh.fetch,
    getAccessToken: async () => TOKEN,
    getConnection: (id) => (id === "c1" ? { orgLogin: "acme", installationId: 42 } : undefined),
    ...over,
  });

test("install の URL は slug から作る（base は差し替えられる）", () => {
  assert.equal(githubInstallUrl(APP), "https://github.com/apps/bantou-test/installations/new");
  assert.equal(githubInstallUrl({ ...APP, webBase: "https://ghe.example/" }), "https://ghe.example/apps/bantou-test/installations/new");
});

test("installation: 頁を辿り、org で all の物だけを受ける。受けない物には理由が付く", async () => {
  const page1 = {
    total_count: 4,
    installations: [
      { id: 1, account: { login: "acme", type: "Organization" }, repository_selection: "all", suspended_at: null },
      { id: 2, account: { login: "alice", type: "User" }, repository_selection: "all", suspended_at: null },
      null, // 形の違う要素は飛ばす
    ],
  };
  const page2 = {
    total_count: 4,
    installations: [
      { id: 3, account: { login: "picky", type: "Organization" }, repository_selection: "selected", suspended_at: null },
      { id: 4, account: { login: "frozen", type: "Organization" }, repository_selection: "all", suspended_at: "2026-01-01T00:00:00Z" },
    ],
  };
  const gh = fakeGithub((req) =>
    req.url.includes("page=2")
      ? json(200, page2)
      : json(200, page1, { link: '<https://api.github.com/user/installations?per_page=100&page=2>; rel="next", <https://api.github.com/user/installations?per_page=100&page=2>; rel="last"' }),
  );
  const list = await listGithubInstallations({ ...APP, fetch: gh.fetch }, TOKEN);
  assert.deepEqual(gh.requests.map((r) => r.url), [
    "https://api.github.com/user/installations?per_page=100",
    "https://api.github.com/user/installations?per_page=100&page=2",
  ]);
  const h = gh.requests[0]!.headers;
  assert.equal(h.authorization, `Bearer ${TOKEN}`);
  assert.equal(h.accept, "application/vnd.github+json");
  assert.ok(h["user-agent"]);
  assert.ok(h["x-github-api-version"]);
  assert.deepEqual(list.map((c) => [c.installationId, c.login, c.accountType, c.repositorySelection, c.acceptable]), [
    [1, "acme", "Organization", "all", true],
    [2, "alice", "User", "all", false],
    [3, "picky", "Organization", "selected", false],
    [4, "frozen", "Organization", "all", false],
  ]);
  assert.equal(list[0]!.reason, undefined);
  assert.match(list[1]!.reason!, /organization ではない/);
  assert.match(list[2]!.reason!, /All repositories/);
  assert.match(list[3]!.reason!, /suspended/);
  assertAcceptableInstallation(list[0]!);
  assert.throws(() => assertAcceptableInstallation(list[2]!), (e: unknown) => e instanceof RepoError && e.code === "forbidden" && /All repositories/.test(e.message));
  assert.throws(() => assertAcceptableInstallation(list[1]!), (e: unknown) => e instanceof RepoError && e.code === "forbidden");
});

test("次の頁の URL が API の外を指していたら、token を送らずに断る", async () => {
  const gh = fakeGithub(() => json(200, { installations: [] }, { link: '<https://evil.example/user/installations?page=2>; rel="next"' }));
  await rejectsRepo(listGithubInstallations({ ...APP, fetch: gh.fetch }, TOKEN), "failed");
  assert.equal(gh.requests.length, 1);
});

test("listRepos: installation のリポジトリを頁を辿って全部返す", async () => {
  const gh = fakeGithub((req) =>
    req.url.includes("page=2")
      ? json(200, { total_count: 3, repositories: [{ name: "c", owner: { login: "acme" }, private: true, default_branch: "trunk" }] })
      : json(
          200,
          {
            total_count: 3,
            repository_selection: "all",
            repositories: [
              { name: "a", owner: { login: "acme" }, private: false, default_branch: "main" },
              { name: "b", owner: { login: "acme" }, private: true, default_branch: null },
              null, // 形の違う要素は飛ばす
            ],
          },
          { link: '<https://api.github.com/user/installations/42/repositories?per_page=100&page=2>; rel="next"' },
        ),
  );
  const repos = await provider(gh).listRepos("c1");
  assert.equal(gh.requests[0]!.url, "https://api.github.com/user/installations/42/repositories?per_page=100");
  assert.equal(gh.requests.length, 2);
  assert.deepEqual(repos, [
    { owner: "acme", name: "a", private: false, defaultBranch: "main" },
    { owner: "acme", name: "b", private: true, defaultBranch: null },
    { owner: "acme", name: "c", private: true, defaultBranch: "trunk" },
  ]);
});

test("接続が無ければ no_connection（GitHub を呼ばない）。token の取り方の断りはそのまま通す", async () => {
  const gh = fakeGithub(() => json(200, {}));
  await rejectsRepo(provider(gh).listRepos("nope"), "no_connection");
  await rejectsRepo(provider(gh).createRepo("nope", { owner: "acme", name: "x", private: true }), "no_connection");
  await rejectsRepo(provider(gh).gitAuth("nope", { owner: "acme", name: "x" }), "no_connection");
  const reauth = provider(gh, { getAccessToken: async () => { throw new RepoError("needs_reauth", "接続し直しが要る"); } });
  await rejectsRepo(reauth.listRepos("c1"), "needs_reauth");
  assert.equal(gh.requests.length, 0);
});

test("createRepo: org に作る（name と private を送る）", async () => {
  const gh = fakeGithub(() => json(201, { name: "new-repo", owner: { login: "acme" }, private: true, default_branch: "main" }));
  const repo = await provider(gh).createRepo("c1", { owner: "Acme", name: "new-repo", private: true });
  assert.equal(gh.requests[0]!.method, "POST");
  assert.equal(gh.requests[0]!.url, "https://api.github.com/orgs/acme/repos");
  assert.deepEqual(JSON.parse(gh.requests[0]!.body!), { name: "new-repo", private: true });
  assert.deepEqual(repo, { owner: "acme", name: "new-repo", private: true, defaultBranch: "main" });
});

test("createRepo: 接続の org でない owner は forbidden（GitHub を呼ばない）", async () => {
  const gh = fakeGithub(() => json(201, {}));
  await rejectsRepo(provider(gh).createRepo("c1", { owner: "other", name: "x", private: true }), "forbidden");
  await rejectsRepo(provider(gh).gitAuth("c1", { owner: "other", name: "x" }), "forbidden");
  assert.equal(gh.requests.length, 0);
});

test("createRepo: 断りの対応（422 同名 → exists、403 → forbidden、404 → not_found、401 → needs_reauth、他 → failed）", async () => {
  const create = (res: Response) => provider(fakeGithub(() => res)).createRepo("c1", { owner: "acme", name: "x", private: true });
  const exists = { message: "Repository creation failed.", errors: [{ resource: "Repository", code: "custom", field: "name", message: "name already exists on this account" }] };
  await rejectsRepo(create(json(422, exists)), "exists");
  const other422 = await rejectsRepo(create(json(422, { message: "Validation Failed", errors: [{ resource: "Repository", code: "custom", field: "name", message: "name is too long" }] })), "failed");
  assert.match(other422.message, /422/);
  const forbidden = await rejectsRepo(create(json(403, { message: `Resource not accessible by integration ${TOKEN}` })), "forbidden");
  assert.match(forbidden.message, /リポジトリの作成が禁じられている/);
  await rejectsRepo(create(json(404, { message: "Not Found" })), "not_found");
  await rejectsRepo(create(json(401, { message: "Bad credentials" })), "needs_reauth");
  await rejectsRepo(create(json(500, { message: "boom" })), "failed");
  await rejectsRepo(create(new Response(`<html>${TOKEN}</html>`, { status: 502 })), "failed");
  await rejectsRepo(create(json(201, { unexpected: true })), "failed");
  await rejectsRepo(create(new Response("<html>created</html>", { status: 201 })), "failed");
});

test("401: refreshRejected が在れば 1 回だけ更新して、もう 1 度だけ試す", async () => {
  const TOKEN2 = "ghu_CCCCaccessTOKEN0000000000000000000002";
  const calls: string[] = [];
  const refreshRejected = async (id: string, rejected: string) => {
    calls.push(`${id}:${rejected === TOKEN}`);
    return TOKEN2;
  };
  const ok = fakeGithub((req) =>
    req.headers.authorization === `Bearer ${TOKEN2}` ? json(200, { repositories: [{ name: "a", owner: { login: "acme" }, private: false, default_branch: "main" }] }) : json(401, { message: "Bad credentials" }),
  );
  assert.equal((await provider(ok, { refreshRejected }).listRepos("c1")).length, 1);
  assert.equal(ok.requests.length, 2);
  assert.deepEqual(calls, ["c1:true"]);

  // 新しい token でも 401 なら needs_reauth（3 度目は無い）
  const still = fakeGithub(() => json(401, { message: "Bad credentials" }));
  await rejectsRepo(provider(still, { refreshRejected }).createRepo("c1", { owner: "acme", name: "x", private: true }), "needs_reauth");
  assert.equal(still.requests.length, 2);
  assert.equal(calls.length, 2);

  // 更新が断られたら、その断りをそのまま通す
  const refused = fakeGithub(() => json(401, { message: "Bad credentials" }));
  const p = provider(refused, { refreshRejected: async () => { throw new RepoError("needs_reauth", "refresh token が無効"); } });
  const e = await rejectsRepo(p.listRepos("c1"), "needs_reauth");
  assert.match(e.message, /refresh token が無効/);
  assert.equal(refused.requests.length, 1);

  // 401 以外（403 等）では更新しない
  const forbidden = fakeGithub(() => json(403, { message: "no" }));
  await rejectsRepo(provider(forbidden, { refreshRejected }).listRepos("c1"), "forbidden");
  assert.equal(calls.length, 2);
});

test("上限の応答は forbidden にせず failed。retry-after を文に入れる", async () => {
  const list = (res: Response) => provider(fakeGithub(() => res)).listRepos("c1");
  const secondary = await rejectsRepo(list(json(403, { message: "You have exceeded a secondary rate limit." }, { "retry-after": "60" })), "failed");
  assert.match(secondary.message, /retry-after: 60 秒/);
  const primary = await rejectsRepo(list(json(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000000" })), "failed");
  assert.match(primary.message, /2023-11-14T22:13:20\.000Z/);
  await rejectsRepo(list(json(429, { message: "slow down" })), "failed");
  const create = await rejectsRepo(
    provider(fakeGithub(() => json(403, { message: "secondary rate limit" }, { "retry-after": "7" }))).createRepo("c1", { owner: "acme", name: "x", private: true }),
    "failed",
  );
  assert.match(create.message, /retry-after: 7 秒/);
});

test("通信の失敗は failed。元の Error の文（秘密の値が入り得る）を混ぜない", async () => {
  const gh = fakeGithub((req) => {
    throw new Error(`ECONNRESET while sending ${req.headers.authorization}`);
  });
  const e = await rejectsRepo(provider(gh).listRepos("c1"), "failed");
  assert.equal((e as { cause?: unknown }).cause, undefined);
});

test("gitAuth: URL に秘密の値は無く、credential は環境変数だけで渡す", async () => {
  const gh = fakeGithub(() => json(200, {}));
  const auth = await provider(gh).gitAuth("c1", { owner: "acme", name: "site" });
  assert.equal(auth.url, "https://github.com/acme/site.git");
  assert.deepEqual(Object.keys(auth.env).sort(), [
    "BANTOU_GITHUB_GIT_TOKEN",
    "GIT_ASKPASS",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_KEY_0",
    "GIT_CONFIG_KEY_1",
    "GIT_CONFIG_VALUE_0",
    "GIT_CONFIG_VALUE_1",
    "GIT_TERMINAL_PROMPT",
  ]);
  assert.equal(auth.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(auth.env.GIT_ASKPASS, "");
  assert.equal(auth.env.GIT_CONFIG_COUNT, "2");
  assert.equal(auth.env.GIT_CONFIG_KEY_0, "credential.helper");
  assert.equal(auth.env.GIT_CONFIG_VALUE_0, "");
  assert.equal(auth.env.GIT_CONFIG_KEY_1, "credential.https://github.com.helper");
  assert.equal(auth.env.BANTOU_GITHUB_GIT_TOKEN, TOKEN);
  // token が在るのは専用の環境変数だけ（helper の文・URL・http.extraHeader には無い）
  for (const [k, v] of Object.entries(auth.env)) if (k !== "BANTOU_GITHUB_GIT_TOKEN") assert.ok(!v.includes(TOKEN), k);
  assert.ok(!JSON.stringify(auth.env).includes("extraHeader"));
  assert.equal(gh.requests.length, 0);
  await auth.dispose();
  await rejectsRepo(provider(gh).gitAuth("c1", { owner: "acme", name: "x/../y" }), "failed");
  await rejectsRepo(provider(gh).gitAuth("c1", { owner: "acme", name: "--upload-pack=x y" }), "failed");
});
