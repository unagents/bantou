// GitHub の接続（#225）: device flow と token の更新。偽の fetch で確かめる（GitHub へは繋がない）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { RepoError } from "../src/project-repo/contract.js";
import { createGithubDeviceFlow, createGithubTokenSource, refreshGithubTokens, type GithubTokens } from "../src/project-repo/github/index.js";
import { fakeGithub, json, leaks } from "./helpers/fake-github.js";

const CLIENT = "Iv1.testclient";
const DEVICE_CODE = "devcode-3584d83530557fdd1f46af8289938c8ef79f9dc5";
const ACCESS = "ghu_AAAAaccessTOKEN0000000000000000000001";
const REFRESH = "ghr_BBBBrefreshTOKEN000000000000000000001";
const ACCESS2 = "ghu_CCCCaccessTOKEN0000000000000000000002";
const REFRESH2 = "ghr_DDDDrefreshTOKEN000000000000000000002";
const SECRETS = [DEVICE_CODE, ACCESS, REFRESH, ACCESS2, REFRESH2];

const tokenBody = (access = ACCESS, refresh = REFRESH) => ({
  access_token: access,
  expires_in: 28800,
  refresh_token: refresh,
  refresh_token_expires_in: 15897600,
  token_type: "bearer",
  scope: "",
});
const deviceBody = { device_code: DEVICE_CODE, user_code: "WDJB-MJHT", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 };

async function rejectsRepo(p: Promise<unknown>, code: string): Promise<RepoError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof RepoError, `RepoError でない: ${String(e)}`);
    assert.equal(e.code, code);
    return e;
  }
  assert.fail(`投げなかった（${code} を期待）`);
}
const errTexts = (e: Error): string[] => [e.message, e.stack ?? "", String((e as { cause?: unknown }).cause ?? "")];

/** 偽の時計と、待った秒数を記録する sleep。 */
function clock(start = 1_000_000) {
  const c = { now: start, slept: [] as number[] };
  return { c, now: () => c.now, sleep: async (ms: number) => { c.slept.push(ms); c.now += ms; } };
}

test("device flow: start は client id だけを送り、device code を外へ出さない", async () => {
  const gh = fakeGithub(() => json(200, deviceBody));
  const { now, sleep } = clock();
  const s = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now, sleep }).start();
  assert.equal(gh.requests[0]!.method, "POST");
  assert.equal(gh.requests[0]!.url, "https://github.com/login/device/code");
  assert.equal(gh.requests[0]!.headers.accept, "application/json");
  assert.deepEqual([...gh.requests[0]!.form.entries()], [["client_id", CLIENT]]);
  assert.equal(s.userCode, "WDJB-MJHT");
  assert.equal(s.verificationUri, "https://github.com/login/device");
  assert.equal(s.expiresAt, 1_000_000 + 900_000);
  assert.equal(s.interval, 5);
  assert.ok(!JSON.stringify(s).includes(DEVICE_CODE));
  assert.ok(!Object.values(s).includes(DEVICE_CODE));
});

test("device flow: pending → slow_down（間隔が延びる）→ 承認。問い合わせは device code と決まった grant_type", async () => {
  const replies = [
    json(200, { error: "authorization_pending" }),
    json(200, { error: "slow_down", interval: 10 }),
    json(200, { error: "slow_down" }), // interval の無い slow_down は 5 秒足す
    json(200, tokenBody()),
  ];
  const gh = fakeGithub((req) => (req.url.endsWith("/login/device/code") ? json(200, deviceBody) : replies.shift()!));
  const { c, now, sleep } = clock();
  const s = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", webBase: "https://gh.test/", fetch: gh.fetch, now, sleep }).start();
  const tokens = await s.waitForTokens();
  assert.deepEqual(c.slept, [5000, 5000, 10000, 15000]);
  assert.equal(s.interval, 15);
  const poll = gh.requests[1]!;
  assert.equal(poll.url, "https://gh.test/login/oauth/access_token");
  assert.equal(poll.form.get("client_id"), CLIENT);
  assert.equal(poll.form.get("device_code"), DEVICE_CODE);
  assert.equal(poll.form.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(poll.form.get("client_secret"), null);
  assert.deepEqual(tokens, {
    accessToken: ACCESS,
    accessTokenExpiresAt: c.now + 28800_000,
    refreshToken: REFRESH,
    refreshTokenExpiresAt: c.now + 15897600_000,
  } satisfies GithubTokens);
});

test("device flow: poll 1 回ごとの状態（pending・expired・denied・disabled）と、その他の断り", async () => {
  const errors = ["authorization_pending", "expired_token", "access_denied", "device_flow_disabled", "incorrect_device_code"];
  const gh = fakeGithub((req) => (req.url.endsWith("/login/device/code") ? json(200, deviceBody) : json(200, { error: errors.shift(), error_description: `about ${DEVICE_CODE}` })));
  const { now, sleep } = clock();
  const s = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now, sleep }).start();
  assert.deepEqual(await s.poll(), { status: "pending", interval: 5 });
  assert.deepEqual(await s.poll(), { status: "expired" });
  assert.deepEqual(await s.poll(), { status: "denied" });
  assert.deepEqual(await s.poll(), { status: "disabled" });
  const e = await rejectsRepo(s.poll(), "failed");
  assert.match(e.message, /incorrect_device_code/);
  assert.deepEqual(leaks(errTexts(e), SECRETS), []);
});

test("device flow: 期限を過ぎたら GitHub を呼ばずに expired。waitForTokens は理由つきで断る", async () => {
  const gh = fakeGithub((req) => (req.url.endsWith("/login/device/code") ? json(200, { ...deviceBody, expires_in: 12 }) : json(200, { error: "authorization_pending" })));
  const { c, now, sleep } = clock();
  const s = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now, sleep }).start();
  const e = await rejectsRepo(s.waitForTokens(), "failed");
  assert.match(e.message, /期限/);
  // 5 秒・10 秒で問い合わせ、15 秒（期限 12 秒の後）は呼ばない
  assert.equal(gh.requests.length, 1 + 2);
  assert.deepEqual(c.slept, [5000, 5000, 5000]);
  c.now += 1;
  assert.deepEqual(await s.poll(), { status: "expired" });
  assert.equal(gh.requests.length, 3);
});

test("device flow: 断られた・無効・通信の失敗は RepoError（秘密の値を含まない）", async () => {
  const { now, sleep } = clock();
  const denied = fakeGithub((req) => (req.url.endsWith("/login/device/code") ? json(200, deviceBody) : json(200, { error: "access_denied" })));
  const s1 = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: denied.fetch, now, sleep }).start();
  await rejectsRepo(s1.waitForTokens(), "forbidden");

  const disabled = fakeGithub(() => json(200, { error: "device_flow_disabled" }));
  const e2 = await rejectsRepo(createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: disabled.fetch, now, sleep }).start(), "failed");
  assert.match(e2.message, /device flow が有効になっていない/);

  const broken = fakeGithub((req) => {
    if (req.url.endsWith("/login/device/code")) return json(200, deviceBody);
    throw new Error(`connect failed while sending ${req.body}`);
  });
  const s3 = await createGithubDeviceFlow({ clientId: CLIENT, appSlug: "bantou", fetch: broken.fetch, now, sleep }).start();
  const e3 = await rejectsRepo(s3.poll(), "failed");
  assert.deepEqual(leaks(errTexts(e3), SECRETS), []);

  const ac = new AbortController();
  ac.abort();
  await rejectsRepo(s1.waitForTokens(ac.signal), "failed");
});

test("更新: client id と refresh token だけを送る（client secret は送らない）", async () => {
  const gh = fakeGithub(() => json(200, tokenBody(ACCESS2, REFRESH2)));
  const t = await refreshGithubTokens({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 5000 }, REFRESH);
  assert.equal(gh.requests[0]!.url, "https://github.com/login/oauth/access_token");
  assert.deepEqual([...gh.requests[0]!.form.entries()].sort(), [["client_id", CLIENT], ["grant_type", "refresh_token"], ["refresh_token", REFRESH]]);
  assert.deepEqual(t, { accessToken: ACCESS2, accessTokenExpiresAt: 5000 + 28800_000, refreshToken: REFRESH2, refreshTokenExpiresAt: 5000 + 15897600_000 });
});

/** 置き場の偽物。出来事の順を events に残す。 */
function memStore(initial: GithubTokens | undefined, events: string[]) {
  const s = {
    tokens: initial,
    reauth: [] as string[],
    failSave: false,
    store: {
      loadTokens: () => s.tokens,
      saveTokens: async (_id: string, t: GithubTokens) => {
        events.push("save:start");
        await new Promise((r) => setTimeout(r, 5));
        if (s.failSave) {
          events.push("save:fail");
          throw new Error(`disk full while writing ${t.accessToken}`);
        }
        s.tokens = t;
        events.push("save:done");
      },
      onNeedsReauth: (_id: string, reason: string) => {
        s.reauth.push(reason);
      },
    },
  };
  return s;
}
const stored = (expiresAt: number | null, refreshExpiresAt: number | null = 9e15): GithubTokens => ({
  accessToken: ACCESS,
  accessTokenExpiresAt: expiresAt,
  refreshToken: REFRESH,
  refreshTokenExpiresAt: refreshExpiresAt,
});
const MIN = 60_000;

test("token source: 余裕の在る token はそのまま返し、GitHub を呼ばない。接続が無ければ no_connection", async () => {
  const gh = fakeGithub(() => json(500, {}));
  const events: string[] = [];
  const s = memStore(stored(1000 + 6 * MIN), events);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  assert.equal(await src.getAccessToken("c1"), ACCESS);
  s.tokens = { accessToken: ACCESS, accessTokenExpiresAt: null, refreshToken: null, refreshTokenExpiresAt: null }; // 期限なしの token
  assert.equal(await src.getAccessToken("c1"), ACCESS);
  assert.equal(gh.requests.length, 0);
  s.tokens = undefined;
  await rejectsRepo(src.getAccessToken("c1"), "no_connection");
});

test("token source: 残り 5 分未満なら先に更新する。同時の呼び出しは 1 回にまとまり、保存が済んでから新しい token を返す", async () => {
  const events: string[] = [];
  const gh = fakeGithub(async () => {
    events.push("refresh:request");
    await new Promise((r) => setTimeout(r, 5));
    events.push("refresh:response");
    return json(200, tokenBody(ACCESS2, REFRESH2));
  });
  const s = memStore(stored(1000 + 4 * MIN), events);
  const lines: string[] = [];
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store, log: (m) => lines.push(m) });
  const got = await Promise.all(
    [1, 2, 3, 4, 5].map(async () => {
      const t = await src.getAccessToken("c1");
      events.push("use");
      return t;
    }),
  );
  assert.deepEqual(got, [ACCESS2, ACCESS2, ACCESS2, ACCESS2, ACCESS2]);
  assert.equal(gh.requests.length, 1);
  assert.equal(gh.requests[0]!.form.get("refresh_token"), REFRESH);
  assert.deepEqual(events, ["refresh:request", "refresh:response", "save:start", "save:done", "use", "use", "use", "use", "use"]);
  assert.equal(s.tokens!.refreshToken, REFRESH2);
  // 次の呼び出しは保存済みの新しい組を使い、更新しない
  assert.equal(await src.getAccessToken("c1"), ACCESS2);
  assert.equal(gh.requests.length, 1);
  assert.deepEqual(leaks(lines, SECRETS), []);
  assert.ok(lines.some((l) => l.includes("connection=c1")));
});

test("token source: 接続が違えば別々に更新する", async () => {
  const gh = fakeGithub(() => json(200, tokenBody(ACCESS2, REFRESH2)));
  const s = memStore(stored(0), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  await Promise.all([src.getAccessToken("c1"), src.getAccessToken("c2")]);
  assert.equal(gh.requests.length, 2);
});

const LOST: (() => Response)[] = [
  () => { throw new Error(`socket hang up after sending ${REFRESH}`); },
  () => json(502, { message: "bad gateway" }),
  () => new Response("<html>oops</html>", { status: 200 }),
  () => json(200, { unexpected: true }),
];

test("token source: 更新の応答を失っても、期限内の access token はそのまま渡す（接続し直しにしない）", async () => {
  for (const reply of LOST) {
    const gh = fakeGithub(reply);
    const s = memStore(stored(1000 + 4 * MIN), []); // access token はまだ 4 分残っている
    const lines: string[] = [];
    const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store, log: (m) => lines.push(m) });
    assert.equal(await src.getAccessToken("c1"), ACCESS);
    assert.equal(gh.requests.length, 1);
    assert.equal(s.reauth.length, 0);
    assert.equal(s.tokens!.refreshToken, REFRESH); // 置き場は触らない
    assert.deepEqual(leaks(lines, SECRETS), []);
  }
});

test("token source: 更新の応答を失う（failed）→ 次の更新が成功する", async () => {
  for (const reply of LOST) {
    let lost = true;
    const gh = fakeGithub(() => (lost ? reply() : json(200, tokenBody(ACCESS2, REFRESH2))));
    const s = memStore(stored(0), []); // access token は期限切れ
    const lines: string[] = [];
    const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store, log: (m) => lines.push(m) });
    const e = await rejectsRepo(src.getAccessToken("c1"), "failed");
    assert.equal(s.reauth.length, 0);
    assert.deepEqual(leaks([...errTexts(e), ...lines], SECRETS), []);
    lost = false;
    assert.equal(await src.getAccessToken("c1"), ACCESS2);
    assert.equal(gh.requests.length, 2);
    assert.equal(gh.requests[1]!.form.get("refresh_token"), REFRESH); // 同じ refresh token でやり直す
    assert.equal(s.tokens!.refreshToken, REFRESH2);
  }
});

test("token source: 更新の応答を失う → 次の更新が bad_refresh_token → needs_reauth（以後は GitHub を呼ばない）", async () => {
  let lost = true;
  const gh = fakeGithub(() => {
    if (lost) throw new Error("socket hang up");
    return json(200, { error: "bad_refresh_token", error_description: `The refresh token ${REFRESH} is invalid` });
  });
  const s = memStore(stored(0), []);
  const lines: string[] = [];
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store, log: (m) => lines.push(m) });
  await rejectsRepo(src.getAccessToken("c1"), "failed");
  assert.equal(s.reauth.length, 0);
  lost = false;
  const e = await rejectsRepo(src.getAccessToken("c1"), "needs_reauth");
  assert.equal(s.reauth.length, 1);
  await rejectsRepo(src.getAccessToken("c1"), "needs_reauth");
  assert.equal(gh.requests.length, 2, "断られた refresh token で呼び直した");
  assert.deepEqual(leaks([...errTexts(e), ...lines, ...s.reauth], SECRETS), []);
});

test("token source: refreshRejected は、期限内でも 1 回更新する。同時の呼び出しは 1 回にまとまる", async () => {
  const gh = fakeGithub(async () => {
    await new Promise((r) => setTimeout(r, 5));
    return json(200, tokenBody(ACCESS2, REFRESH2));
  });
  const s = memStore(stored(1000 + 60 * MIN), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  // 進行中の物が在っても、順に走る（同じ refresh token を 2 度送らない）
  const got = await Promise.all([src.getAccessToken("c1"), src.refreshRejected("c1", ACCESS), src.refreshRejected("c1", ACCESS), src.getAccessToken("c1")]);
  assert.deepEqual(got, [ACCESS, ACCESS2, ACCESS2, ACCESS]);
  assert.equal(gh.requests.length, 1);
  assert.equal(s.tokens!.refreshToken, REFRESH2);
  // 置き場の組が既に別の物なら、更新せずにそれを返す
  assert.equal(await src.refreshRejected("c1", ACCESS), ACCESS2);
  assert.equal(gh.requests.length, 1);
});

test("token source: refreshRejected で GitHub が断れば needs_reauth。応答を失えば failed（断られた token は渡さない）", async () => {
  let reply: () => Response = () => { throw new Error("socket hang up"); };
  const gh = fakeGithub(() => reply());
  const s = memStore(stored(1000 + 60 * MIN), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  await rejectsRepo(src.refreshRejected("c1", ACCESS), "failed");
  assert.equal(s.reauth.length, 0);
  reply = () => json(200, { error: "bad_refresh_token" });
  await rejectsRepo(src.refreshRejected("c1", ACCESS), "needs_reauth");
  assert.equal(s.reauth.length, 1);
  s.tokens = { accessToken: ACCESS, accessTokenExpiresAt: null, refreshToken: null, refreshTokenExpiresAt: null }; // 更新の手段が無い
  await rejectsRepo(src.refreshRejected("c1", ACCESS), "needs_reauth");
  assert.equal(gh.requests.length, 2);
});

test("token source: 接続し直して組が替われば、また使える", async () => {
  const gh = fakeGithub(() => json(200, { error: "bad_refresh_token", error_description: `The refresh token ${REFRESH} is invalid` }));
  const s = memStore(stored(0), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  const e = await rejectsRepo(src.getAccessToken("c1"), "needs_reauth");
  assert.deepEqual(leaks([...errTexts(e), ...s.reauth], SECRETS), []);
  assert.equal(s.reauth.length, 1);
  s.tokens = { accessToken: ACCESS2, accessTokenExpiresAt: 1000 + 60 * MIN, refreshToken: REFRESH2, refreshTokenExpiresAt: 9e15 };
  assert.equal(await src.getAccessToken("c1"), ACCESS2);
  assert.equal(gh.requests.length, 1);
});

test("token source: refresh token の期限切れ・更新の手段が無い時は、GitHub を呼ばずに needs_reauth", async () => {
  const gh = fakeGithub(() => json(200, tokenBody(ACCESS2, REFRESH2)));
  const s = memStore(stored(0, 999), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  await rejectsRepo(src.getAccessToken("c1"), "needs_reauth");
  s.tokens = { accessToken: ACCESS, accessTokenExpiresAt: 0, refreshToken: null, refreshTokenExpiresAt: null };
  await rejectsRepo(src.getAccessToken("c1"), "needs_reauth");
  assert.equal(gh.requests.length, 0);
  assert.equal(s.reauth.length, 2);
});

test("token source: client id の誤り等のはっきりした断りは failed（接続し直しにはしない）", async () => {
  const gh = fakeGithub(() => json(200, { error: "incorrect_client_credentials" }));
  const s = memStore(stored(0), []);
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store });
  const e = await rejectsRepo(src.getAccessToken("c1"), "failed");
  assert.match(e.message, /incorrect_client_credentials/);
  assert.equal(s.reauth.length, 0);
});

test("token source: 保存に失敗した新しい組は使わない。次の呼び出しは保存からやり直し、もう 1 度は更新しない", async () => {
  const events: string[] = [];
  const gh = fakeGithub(() => json(200, tokenBody(ACCESS2, REFRESH2)));
  const s = memStore(stored(0), events);
  s.failSave = true;
  const lines: string[] = [];
  const src = createGithubTokenSource({ clientId: CLIENT, appSlug: "bantou", fetch: gh.fetch, now: () => 1000, store: s.store, log: (m) => lines.push(m) });
  const e = await rejectsRepo(src.getAccessToken("c1"), "failed");
  assert.deepEqual(leaks([...errTexts(e), ...lines], SECRETS), []);
  assert.equal(s.tokens!.refreshToken, REFRESH);
  s.failSave = false;
  assert.equal(await src.getAccessToken("c1"), ACCESS2);
  assert.equal(gh.requests.length, 1);
  assert.equal(s.tokens!.refreshToken, REFRESH2);
  assert.deepEqual(events, ["save:start", "save:fail", "save:start", "save:done"]);
});
