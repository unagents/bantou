// GitHub の接続の繋ぎ込み（#225）: 台帳（account と接続）・接続の流れ（device flow）・GraphQL。
// GitHub へは繋がない（偽の fetch = test/helpers/fake-github.ts）。時計と poll の待ちは差し替える。値はどれも偽物。
// 最後の「継ぎ目」だけ、手元の HTTP の server（127.0.0.1）と本物の git を使う。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, normalize } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { graphql } from "graphql";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseConfig } from "../src/config.js";
import { buildSchema } from "../src/graphql/schema.js";
import { RepoError, type RepoErrorCode } from "../src/project-repo/contract.js";
import { createRepoConnectionStore, REPO_CONNECTIONS_FILE } from "../src/project-repo/connections.js";
import { GITHUB_AUTHORIZED_TTL_MS, GITHUB_FINISHED_TTL_MS, GITHUB_GIT_TOKEN_ENV, type GithubAppConfig } from "../src/project-repo/github/index.js";
import { createRepoService, type RepoService } from "../src/project-repo/service.js";
import { registerTools } from "../src/tools.js";
import { fakeGithub, json, leaks, type FakeRequest } from "./helpers/fake-github.js";
import { testTmp } from "./helpers/test-tmp.js";
import { waitUntil } from "./helpers/wait-until.js";

const run = promisify(execFile);
const APP: GithubAppConfig = { clientId: "Iv1.fakeclientid0001", appSlug: "bantou-test" };
const HOUR = 60 * 60 * 1000;

let root: string;
let dirSeq = 0;
before(() => {
  root = mkdtempSync(join(testTmp(), "repo-github-"));
});
after(() => {
  rmSync(root, { recursive: true, force: true });
});

interface FakeUser {
  id: number;
  login: string;
}
interface Pair {
  access: string;
  refresh: string;
  user: FakeUser;
  /** access token が効くか。 */
  live: boolean;
  /** refresh token を使い終えたか（1 回だけ使える）。 */
  spent: boolean;
}
interface Device {
  deviceCode: string;
  userCode: string;
  status: "pending" | "authorized" | "denied" | "expired";
  user?: FakeUser;
  slowDown: number;
}
interface RawInstallation {
  id: number;
  account: { login: string; type: string };
  repository_selection: string;
  suspended_at: string | null;
}

const ALICE: FakeUser = { id: 1001, login: "alice" };
const BOB: FakeUser = { id: 2002, login: "bob" };
const inst = (id: number, login: string, over: Partial<{ type: string; selection: string; suspended: boolean }> = {}): RawInstallation => ({
  id,
  account: { login, type: over.type ?? "Organization" },
  repository_selection: over.selection ?? "all",
  suspended_at: over.suspended ? "2026-01-01T00:00:00Z" : null,
});

/** 偽の GitHub（device flow・token の更新・REST）。refresh token は 1 回で切り替わり、使い終えた物は断る。 */
function world() {
  let seq = 0;
  const w = {
    clock: 1_800_000_000_000,
    sleeps: [] as number[],
    logs: [] as string[],
    devices: [] as Device[],
    pairs: [] as Pair[],
    /** 利用者の login → 見える installation。 */
    installations: {} as Record<string, RawInstallation[]>,
    /** installation の id → リポジトリ。 */
    repos: {} as Record<number, { name: string; owner: { login: string }; private: boolean; default_branch: string }[]>,
    refreshGrants: 0,
    /** true の間、REST は token が効いていても 401 を返す。 */
    restAlways401: false,
    web: "https://github.com",
    issue(user: FakeUser): Pair {
      seq += 1;
      const p: Pair = { access: `ghu_FAKEaccess${String(seq).padStart(6, "0")}`, refresh: `ghr_FAKErefresh${String(seq).padStart(6, "0")}`, user, live: true, spent: false };
      w.pairs.push(p);
      return p;
    },
    /** 利用者がブラウザでコードを入れて承認した事にする。 */
    approve(userCode: string, user: FakeUser): void {
      const d = w.devices.find((x) => x.userCode === userCode);
      assert.ok(d, "その user code の流れが無い");
      d.status = "authorized";
      d.user = user;
    },
    /** その利用者の承認を全部取り消す（access token も refresh token も効かなくなる）。 */
    revoke(user: FakeUser): void {
      for (const p of w.pairs) if (p.user.id === user.id) { p.live = false; p.spent = true; }
    },
    /** 出してはいけない値（token・device code・user code）。 */
    secrets(): string[] {
      return [...w.pairs.flatMap((p) => [p.access, p.refresh]), ...w.devices.flatMap((d) => [d.deviceCode, d.userCode])];
    },
    now: () => w.clock,
    sleep: (ms: number, signal: AbortSignal): Promise<void> => {
      w.sleeps.push(ms);
      return new Promise((r) => {
        if (signal.aborted) return r();
        setTimeout(r, 1);
      });
    },
    log: (m: string) => void w.logs.push(m),
  };
  const tokenBody = (p: Pair) => ({ access_token: p.access, token_type: "bearer", expires_in: 28_800, refresh_token: p.refresh, refresh_token_expires_in: 15_897_600, scope: "" });
  const gh = fakeGithub((req: FakeRequest) => {
    const u = new URL(req.url);
    const path = u.pathname;
    if (path === "/login/device/code") {
      assert.equal(req.form.get("client_id"), APP.clientId);
      seq += 1;
      const d: Device = { deviceCode: `fake-device-code-${seq}-0123456789abcdef`, userCode: `WXYZ-${String(1000 + seq)}`, status: "pending", slowDown: 0 };
      w.devices.push(d);
      return json(200, { device_code: d.deviceCode, user_code: d.userCode, verification_uri: `${w.web}/login/device`, expires_in: 900, interval: 5 });
    }
    if (path === "/login/oauth/access_token") {
      if (req.form.get("grant_type") === "refresh_token") {
        w.refreshGrants += 1;
        const old = w.pairs.find((p) => p.refresh === req.form.get("refresh_token"));
        if (!old || old.spent) return json(200, { error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." });
        old.spent = true;
        old.live = false;
        return json(200, tokenBody(w.issue(old.user)));
      }
      const d = w.devices.find((x) => x.deviceCode === req.form.get("device_code"));
      if (!d || d.status === "expired") return json(200, { error: "expired_token" });
      if (d.slowDown > 0) {
        d.slowDown -= 1;
        return json(200, { error: "slow_down", interval: 10 });
      }
      if (d.status === "pending") return json(200, { error: "authorization_pending" });
      if (d.status === "denied") return json(200, { error: "access_denied" });
      d.status = "expired"; // 1 回だけ token に替えられる
      return json(200, tokenBody(w.issue(d.user!)));
    }
    // ここから REST（Bearer の token）
    const pair = w.pairs.find((p) => `Bearer ${p.access}` === req.headers.authorization);
    if (!pair || !pair.live || w.restAlways401) return json(401, { message: "Bad credentials" });
    if (path === "/user") return json(200, { id: pair.user.id, login: pair.user.login, type: "User" });
    if (path === "/user/installations") {
      const list = w.installations[pair.user.login] ?? [];
      return json(200, { total_count: list.length, installations: list });
    }
    const m = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
    if (m) {
      const list = w.repos[Number(m[1])] ?? [];
      return json(200, { total_count: list.length, repositories: list });
    }
    const c = /^\/orgs\/([^/]+)\/repos$/.exec(path);
    if (c && req.method === "POST") {
      const b = JSON.parse(req.body ?? "{}") as { name: string; private: boolean };
      return json(201, { name: b.name, owner: { login: c[1] }, private: b.private, default_branch: "main" });
    }
    return json(404, { message: "Not Found" });
  });
  return Object.assign(w, { gh });
}
type World = ReturnType<typeof world>;

function newDir(): string {
  const dir = join(root, `state-${++dirSeq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** service を作る（test の終わりに、裏の poll を止める）。app を渡さなければ設定済み。 */
function service(t: TestContext, w: World, dir: string, over: { app?: () => GithubAppConfig | undefined; maxFlows?: number; webBase?: string } = {}): RepoService {
  const svc = createRepoService({
    stateDir: dir,
    log: w.log,
    github: { app: over.app ?? (() => APP), fetch: w.gh.fetch, now: w.now, sleep: w.sleep, ...(over.maxFlows !== undefined ? { maxFlows: over.maxFlows } : {}), ...(over.webBase !== undefined ? { webBase: over.webBase } : {}) },
  });
  t.after(() => svc.github.close());
  return svc;
}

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

/** 流れを始め、利用者が承認し、center が気づくまで待つ。 */
async function authorize(svc: RepoService, w: World, user: FakeUser): Promise<string> {
  const flow = await svc.github.startConnect();
  w.approve(flow.userCode!, user);
  await waitUntil("承認に気づく", async () => (await svc.github.connectStatus(flow.flowId)).state === "authorized");
  return flow.flowId;
}

const fileOf = (dir: string) => JSON.parse(readFileSync(join(dir, REPO_CONNECTIONS_FILE), "utf8")) as {
  version: number;
  connections: { id: string; kind: string; account?: string; secret: Record<string, unknown> }[];
  accounts?: { id: string; kind: string; label: string; state: string; reason?: string; secret: Record<string, unknown> }[];
};

/** 応答・log・Error の文に秘密の値が無い事。 */
function assertNoLeak(w: World, texts: string[], label: string): void {
  assert.deepEqual(leaks(texts, w.secrets()), [], `${label} に秘密の値が出ている`);
}

test("設定: config の github（clientId・appSlug）は任意。在れば読み、形が違えば断る", () => {
  assert.equal(parseConfig({}, "/tmp/c.json").github, undefined);
  assert.deepEqual(parseConfig({ github: { clientId: "Iv1.x", appSlug: "my-app" } }, "/tmp/c.json").github, { clientId: "Iv1.x", appSlug: "my-app" });
  assert.throws(() => parseConfig({ github: { clientId: "Iv1.x" } }, "/tmp/c.json"), /github\.appSlug/);
  assert.throws(() => parseConfig({ github: { clientId: "", appSlug: "a" } }, "/tmp/c.json"), /github\.clientId/);
  assert.throws(() => parseConfig({ github: { clientId: "Iv1.x", appSlug: "a/b" } }, "/tmp/c.json"), /github\.appSlug/);
});

test("通し: 始める → waiting → 承認 → 候補 → 選ぶ → 接続が一覧に出て、リポジトリの一覧・新規作成・git の認証が使える", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme")];
  w.repos[11] = [{ name: "app", owner: { login: "acme" }, private: true, default_branch: "main" }];

  const started = await svc.github.startConnect();
  assert.equal(started.state, "waiting");
  assert.equal(started.userCode, w.devices[0].userCode);
  assert.equal(started.verificationUri, "https://github.com/login/device");
  assert.equal(started.expiresAt, w.clock + 900_000);
  assert.equal(started.installUrl, "https://github.com/apps/bantou-test/installations/new");
  // device code は center の外へ出ない
  assert.ok(!JSON.stringify(started).includes(w.devices[0].deviceCode));
  assert.deepEqual(Object.keys(started).sort(), ["expiresAt", "flowId", "installUrl", "state", "userCode", "verificationUri"]);

  // 裏で poll している（間隔は GitHub の指示。slow_down で延びる）
  await waitUntil("poll が始まる", () => w.gh.requests.filter((r) => r.url.endsWith("/login/oauth/access_token")).length >= 2);
  assert.equal((await svc.github.connectStatus(started.flowId)).state, "waiting");
  assert.ok(w.sleeps.length >= 2 && w.sleeps.every((ms) => ms === 5000), `間隔: ${w.sleeps.join(",")}`);
  const before = w.sleeps.length;
  w.devices[0].slowDown = 1;
  await waitUntil("slow_down の後の待ち", () => w.sleeps.length >= before + 3);
  assert.equal(w.sleeps.at(-1), 10_000);
  // まだ承認されていない流れは、接続にできない
  await rejectsWith(svc.github.completeConnect(started.flowId, [11]), "failed");

  w.approve(started.userCode!, ALICE);
  const st = await waitUntil("承認に気づく", async () => {
    const s = await svc.github.connectStatus(started.flowId);
    return s.state === "authorized" ? s : null;
  });
  assert.equal(st.login, "alice");
  assert.equal(st.userCode, undefined);
  assert.equal(st.verificationUri, undefined);
  assert.equal(st.expiresAt, w.clock + GITHUB_AUTHORIZED_TTL_MS);
  assert.deepEqual(st.installations, [{ installationId: 11, login: "acme", acceptable: true }]);
  // 承認の後は poll しない
  const polls = w.gh.requests.filter((r) => r.url.endsWith("/login/oauth/access_token")).length;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.gh.requests.filter((r) => r.url.endsWith("/login/oauth/access_token")).length, polls);
  // 選ぶまでは何も保存しない（新しい利用者の token は流れの中だけ）
  assert.equal(existsSync(join(dir, REPO_CONNECTIONS_FILE)), false);

  // 利用者がブラウザで別の org に app を入れると、次の状態の読みで出る
  w.installations.alice.push(inst(12, "beta"));
  assert.deepEqual((await svc.github.connectStatus(started.flowId)).installations?.map((i) => i.login), ["acme", "beta"]);

  const [conn] = await svc.github.completeConnect(started.flowId, [11]);
  assert.deepEqual(conn, { id: conn.id, kind: "github", label: "acme", baseUrl: "https://github.com", owners: ["acme"], state: "ok" });
  assert.match(conn.id, /^github-[0-9a-f]{12}$/);
  assert.deepEqual(svc.list(), [conn]);
  assert.deepEqual(svc.connections.get(conn.id), conn);
  // 既に接続の在る org は、候補にその接続の id が付く
  assert.deepEqual((await svc.github.connectStatus(started.flowId)).installations, [
    { installationId: 11, login: "acme", acceptable: true, connection: conn.id },
    { installationId: 12, login: "beta", acceptable: true },
  ]);

  assert.deepEqual(await svc.listRepos(conn.id), [{ owner: "acme", name: "app", private: true, defaultBranch: "main" }]);
  const provider = svc.connections.provider("github");
  assert.ok(provider);
  assert.deepEqual(await provider.createRepo(conn.id, { owner: "acme", name: "new", private: true }), { owner: "acme", name: "new", private: true, defaultBranch: null });
  await rejectsWith(provider.createRepo(conn.id, { owner: "other", name: "x", private: true }), "forbidden");
  const auth = await provider.gitAuth(conn.id, { owner: "acme", name: "app" });
  assert.equal(auth.url, "https://github.com/acme/app.git");
  assert.equal(auth.env[GITHUB_GIT_TOKEN_ENV], w.pairs[0].access);
  await auth.dispose();

  // 同じ org をもう 1 度選ぶと、接続を増やさず同じ id のまま
  const [again] = await svc.github.completeConnect(started.flowId, [11]);
  assert.equal(again.id, conn.id);
  assert.equal(svc.list().length, 1);

  // GitHub へは偽の fetch だけ（本物の host へ出ていない事は、fetch を差し替えている事で保証）。REST は api.github.com、OAuth は github.com
  assert.ok(w.gh.requests.every((r) => r.url.startsWith("https://github.com/login/") || r.url.startsWith("https://api.github.com/")));
  assertNoLeak(w, [...w.logs, JSON.stringify(svc.list()), JSON.stringify(st)], "log・応答");
});

test("受けない installation: 「選んだリポジトリだけ」・止められた物・個人の account は理由つきで断り、何も保存しない", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme"), inst(21, "picky", { selection: "selected" }), inst(22, "frozen", { suspended: true }), inst(23, "alice", { type: "User" })];
  const flowId = await authorize(svc, w, ALICE);
  const st = await svc.github.connectStatus(flowId);
  assert.deepEqual(st.installations?.map((i) => [i.login, i.acceptable]), [["acme", true], ["picky", false], ["frozen", false], ["alice", false]]);
  assert.match(st.installations![1].reason!, /選んだリポジトリだけ/);
  assert.match(st.installations![2].reason!, /suspended/);
  assert.match(st.installations![3].reason!, /organization ではない/);

  assert.match(await rejectsWith(svc.github.completeConnect(flowId, [21]), "forbidden"), /選んだリポジトリだけ/);
  assert.match(await rejectsWith(svc.github.completeConnect(flowId, [22]), "forbidden"), /suspended/);
  assert.match(await rejectsWith(svc.github.completeConnect(flowId, [23]), "forbidden"), /organization ではない/);
  // 受けられる物と一緒に選んでも、全部を断る（半端に保存しない）
  await rejectsWith(svc.github.completeConnect(flowId, [11, 21]), "forbidden");
  // 見えない installation・空の選択
  await rejectsWith(svc.github.completeConnect(flowId, [999]), "not_found");
  await rejectsWith(svc.github.completeConnect(flowId, []), "failed");
  assert.deepEqual(svc.list(), []);
  assert.equal(existsSync(join(dir, REPO_CONNECTIONS_FILE)), false);
  // 断った後も流れは生きている
  assert.equal((await svc.github.completeConnect(flowId, [11])).length, 1);
});

test("GitHub App が設定されていない center: 接続の追加だけ理由つきで断る。既に在る接続は一覧に出て、外せる", async (t) => {
  const w = world();
  const dir = newDir();
  let app: GithubAppConfig | undefined;
  const svc = service(t, w, dir, { app: () => app });
  assert.match(await rejectsWith(svc.github.startConnect(), "failed"), /GitHub App が設定されていない/);
  assert.deepEqual(svc.list(), []);
  assert.equal(w.gh.requests.length, 0);

  // 設定を足すと、作り直さずに使える（使うたびに読む）
  app = APP;
  w.installations.alice = [inst(11, "acme")];
  const [conn] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11]);

  // 設定が消えた後: 一覧は出る。使う所は断る。外せる
  app = undefined;
  assert.deepEqual(svc.list(), [conn]);
  assert.match(await rejectsWith(svc.listRepos(conn.id), "failed"), /GitHub App が設定されていない/);
  assert.match(await rejectsWith(svc.connections.provider("github")!.gitAuth(conn.id, { owner: "acme", name: "x" }), "failed"), /GitHub App が設定されていない/);
  assert.equal((await svc.disconnect(conn.id)).removed, true);
  assert.deepEqual(svc.list(), []);
});

test("期限切れ・断り・失敗: 流れの状態に理由が出る。終わった流れは接続にできず、しばらくして消える", async (t) => {
  const w = world();
  const svc = service(t, w, newDir());

  // 期限切れ（時計で）
  const a = await svc.github.startConnect();
  w.clock += 900_000;
  const expired = await svc.github.connectStatus(a.flowId);
  assert.equal(expired.state, "expired");
  assert.match(expired.message!, /期限/);
  assert.equal(expired.userCode, undefined);
  await rejectsWith(svc.github.completeConnect(a.flowId, [11]), "failed");

  // 期限切れ（GitHub の答えで）
  const b = await svc.github.startConnect();
  w.devices[1].status = "expired";
  await waitUntil("期限切れに気づく", async () => (await svc.github.connectStatus(b.flowId)).state === "expired");

  // 利用者が断った
  const c = await svc.github.startConnect();
  w.devices[2].status = "denied";
  const denied = await waitUntil("断りに気づく", async () => {
    const s = await svc.github.connectStatus(c.flowId);
    return s.state === "denied" ? s : null;
  });
  assert.match(denied.message!, /断った/);

  // 承認されたが、利用者を確かめられない（REST が断る）
  const d = await svc.github.startConnect();
  w.restAlways401 = true;
  w.approve(d.userCode!, ALICE);
  const failed = await waitUntil("失敗に気づく", async () => {
    const s = await svc.github.connectStatus(d.flowId);
    return s.state === "failed" ? s : null;
  });
  assert.match(failed.message!, /利用者の確認/);
  w.restAlways401 = false;

  // 終わった流れは、しばらく状態を読める。その後は消える
  w.clock += GITHUB_FINISHED_TTL_MS - 1;
  assert.equal((await svc.github.connectStatus(c.flowId)).state, "denied");
  w.clock += 1;
  assert.match(await rejectsWith(svc.github.connectStatus(c.flowId), "not_found"), /始めからやり直す/);
  await rejectsWith(svc.github.connectStatus("no-such-flow"), "not_found");
  assert.deepEqual(svc.list(), []);
  assertNoLeak(w, [...w.logs, JSON.stringify([expired, denied, failed])], "log・応答");
});

test("流れは数に上限が在り、古い物から捨てる。承認の後も期限で消える。取り消せる", async (t) => {
  const w = world();
  const svc = service(t, w, newDir(), { maxFlows: 3 });
  w.installations.alice = [inst(11, "acme")];
  const f1 = await svc.github.startConnect();
  w.clock += 1;
  const f2 = await svc.github.startConnect();
  w.clock += 1;
  const f3 = await svc.github.startConnect();
  w.clock += 1;
  // f2 を終わらせる（断り）。次に始めると、終わった f2 が先に捨てられる
  w.devices[1].status = "denied";
  await waitUntil("断りに気づく", async () => (await svc.github.connectStatus(f2.flowId)).state === "denied");
  const f4 = await svc.github.startConnect();
  await rejectsWith(svc.github.connectStatus(f2.flowId), "not_found");
  assert.equal((await svc.github.connectStatus(f1.flowId)).state, "waiting");
  // 全部が進行中なら、いちばん古い物を捨てる
  w.clock += 1;
  const f5 = await svc.github.startConnect();
  await rejectsWith(svc.github.connectStatus(f1.flowId), "not_found");
  for (const f of [f3, f4, f5]) assert.equal((await svc.github.connectStatus(f.flowId)).state, "waiting");

  // 取り消し
  assert.equal(svc.github.cancelConnect(f3.flowId), true);
  assert.equal(svc.github.cancelConnect(f3.flowId), false);
  await rejectsWith(svc.github.connectStatus(f3.flowId), "not_found");

  // 承認された流れも、選ばないまま時間が経つと消える（token は保存されない）
  w.approve(f4.userCode!, ALICE);
  await waitUntil("承認に気づく", async () => (await svc.github.connectStatus(f4.flowId)).state === "authorized");
  w.clock += GITHUB_AUTHORIZED_TTL_MS;
  await rejectsWith(svc.github.completeConnect(f4.flowId, [11]), "not_found");
  assert.deepEqual(svc.list(), []);

  // 止めると poll も止まる
  svc.github.close();
  const n = w.gh.requests.length;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.gh.requests.length, n);
});

test("1 人の利用者の 2 つの org: token は account に 1 組だけ。更新は 1 回にまとまり、両方の接続が新しい組を使う", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme"), inst(12, "beta")];
  w.repos[11] = [{ name: "a", owner: { login: "acme" }, private: true, default_branch: "main" }];
  w.repos[12] = [{ name: "b", owner: { login: "beta" }, private: false, default_branch: "main" }];
  const [acme, beta] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11, 12]);
  assert.deepEqual([acme.label, beta.label], ["acme", "beta"]);

  // 保存の形: account 1 件に token、接続 2 件はその account を指すだけ（token の写しを持たない）
  let f = fileOf(dir);
  assert.equal(f.version, 1);
  assert.deepEqual(f.accounts?.map((a) => [a.id, a.kind, a.label, a.state]), [["github-user-1001", "github", "alice", "ok"]]);
  assert.equal(f.accounts![0].secret.accessToken, w.pairs[0].access);
  assert.equal(f.accounts![0].secret.refreshToken, w.pairs[0].refresh);
  assert.deepEqual(f.connections.map((c) => [c.id, c.account, c.secret]), [
    [acme.id, "github-user-1001", { orgLogin: "acme", installationId: 11 }],
    [beta.id, "github-user-1001", { orgLogin: "beta", installationId: 12 }],
  ]);
  assert.equal(statSync(join(dir, REPO_CONNECTIONS_FILE)).mode & 0o777, 0o600);

  // access token の期限が切れた後、両方の接続を同時に使う: 更新は 1 回だけ（2 回目は切り替わった refresh token で断られる筈）
  w.clock += 8 * HOUR;
  const [ra, rb] = await Promise.all([svc.listRepos(acme.id), svc.listRepos(beta.id)]);
  assert.deepEqual([ra[0].name, rb[0].name], ["a", "b"]);
  assert.equal(w.refreshGrants, 1);
  f = fileOf(dir);
  assert.equal(f.accounts!.length, 1);
  assert.equal(f.accounts![0].secret.accessToken, w.pairs[1].access);
  assert.equal(f.accounts![0].secret.refreshToken, w.pairs[1].refresh);
  assert.deepEqual(svc.list().map((c) => c.state), ["ok", "ok"]);

  // GitHub が期限前の access token を 401 で断った時も、更新は 1 回で、両方が続けて使える
  w.pairs[1].live = false;
  await Promise.all([svc.listRepos(acme.id), svc.listRepos(beta.id)]);
  assert.equal(w.refreshGrants, 2);
  assert.equal(fileOf(dir).accounts![0].secret.accessToken, w.pairs[2].access);

  // 作り直した service（center の再起動）でも、保存した組で使える
  const svc2 = service(t, w, dir);
  assert.deepEqual(svc2.list(), [acme, beta]);
  assert.equal((await svc2.listRepos(beta.id))[0].name, "b");
  assert.equal(w.refreshGrants, 2);

  // 既に在る接続から、新しいコード無しで org を足す
  w.installations.alice.push(inst(13, "gamma"), inst(24, "picky", { selection: "selected" }));
  const cands = await svc2.github.installations(acme.id);
  assert.equal(cands.login, "alice");
  assert.equal(cands.installUrl, "https://github.com/apps/bantou-test/installations/new");
  assert.deepEqual(cands.installations.map((i) => [i.login, i.acceptable, i.connection]), [["acme", true, acme.id], ["beta", true, beta.id], ["gamma", true, undefined], ["picky", false, undefined]]);
  await rejectsWith(svc2.github.addInstallations(acme.id, [24]), "forbidden");
  const [gamma] = await svc2.github.addInstallations(acme.id, [13]);
  assert.equal(gamma.label, "gamma");
  assert.equal(fileOf(dir).accounts!.length, 1);
  assert.equal(fileOf(dir).connections.length, 3);
  assert.equal(w.devices.length, 1); // device flow は最初の 1 回だけ
  assertNoLeak(w, [...w.logs, JSON.stringify(svc2.list()), JSON.stringify(cands)], "log・応答");
});

test("接続し直し: account の token が死ぬと、その account の接続が全部 needs-reauth。同じ利用者が承認し直すと、同じ id のまま ok に戻る", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme"), inst(12, "beta")];
  w.installations.bob = [inst(31, "bobs")];
  const [acme, beta] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11, 12]);
  const [bobs] = await svc.github.completeConnect(await authorize(svc, w, BOB), [31]);
  assert.equal(fileOf(dir).accounts!.length, 2);

  // alice の承認が取り消された: 401 → 更新も断られる → needs_reauth
  w.revoke(ALICE);
  await rejectsWith(svc.listRepos(acme.id), "needs_reauth");
  const states = () => svc.list().map((c) => [c.label, c.state]);
  assert.deepEqual(states(), [["acme", "needs-reauth"], ["beta", "needs-reauth"], ["bobs", "ok"]]);
  assert.match(svc.connections.get(beta.id)!.reason!, /接続し直し/);
  // 以後は GitHub に聞かずに断る
  const n = w.gh.requests.length;
  await rejectsWith(svc.listRepos(beta.id), "needs_reauth");
  await rejectsWith(svc.connections.provider("github")!.gitAuth(beta.id, { owner: "beta", name: "x" }), "needs_reauth");
  await rejectsWith(svc.github.installations(acme.id), "needs_reauth");
  assert.equal(w.gh.requests.length, n);
  // 別の利用者の接続は無事
  assert.deepEqual(await svc.listRepos(bobs.id), []);
  // 保存されている（作り直しても同じ）
  assert.deepEqual(fileOf(dir).accounts!.map((a) => [a.label, a.state]), [["alice", "needs-reauth"], ["bob", "ok"]]);
  assert.deepEqual(service(t, w, dir).list().map((c) => [c.label, c.state]), [["acme", "needs-reauth"], ["beta", "needs-reauth"], ["bobs", "ok"]]);

  // 同じ利用者が承認し直す: 承認に気づいた時点で（org を選び直さなくても）全部が同じ id で戻る
  await authorize(svc, w, ALICE);
  assert.deepEqual(svc.list(), [acme, beta, bobs]);
  assert.deepEqual(await svc.listRepos(acme.id), []);
  assert.deepEqual(await svc.listRepos(beta.id), []);
  assert.equal(fileOf(dir).accounts!.length, 2);

  // REST が最後まで 401（更新は通るのに断られ続ける）でも、接続し直しの状態にして保存する
  w.restAlways401 = true;
  await rejectsWith(svc.listRepos(bobs.id), "needs_reauth");
  w.restAlways401 = false;
  assert.deepEqual(states(), [["acme", "ok"], ["beta", "ok"], ["bobs", "needs-reauth"]]);
  assert.match(svc.connections.get(bobs.id)!.reason!, /GitHub が token を受け付けない/);
  assert.equal(fileOf(dir).accounts!.find((a) => a.label === "bob")!.state, "needs-reauth");
  assertNoLeak(w, [...w.logs, JSON.stringify(svc.list())], "log・応答");
});

test("別の利用者が同じ org を選ぶと、接続の id を保って account を付け替える（指されなくなった account の token は消す）", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme")];
  w.installations.bob = [inst(11, "ACME")];
  const [a] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11]);
  const [b] = await svc.github.completeConnect(await authorize(svc, w, BOB), [11]);
  assert.equal(b.id, a.id);
  const f = fileOf(dir);
  assert.deepEqual(f.accounts!.map((x) => x.id), ["github-user-2002"]);
  assert.deepEqual(f.connections.map((c) => c.account), ["github-user-2002"]);
  assert.ok(!JSON.stringify(f).includes(w.pairs[0].access));
});

test("切断: 同じ利用者の接続が残る間は token を残す。最後の 1 つを外すと center の token を消す（GitHub の側の承認は残ると伝える）", async (t) => {
  const w = world();
  const dir = newDir();
  const svc = service(t, w, dir);
  w.installations.alice = [inst(11, "acme"), inst(12, "beta")];
  const [acme, beta] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11, 12]);
  const n = w.gh.requests.length;

  const first = await svc.disconnect(acme.id);
  assert.deepEqual({ id: first.id, removed: first.removed, remoteToken: first.remoteToken }, { id: acme.id, removed: true, remoteToken: "none" });
  assert.match(first.message!, /token は center に残した/);
  assert.equal(fileOf(dir).accounts!.length, 1);
  assert.deepEqual(svc.list(), [beta]);
  assert.deepEqual(await svc.listRepos(beta.id), []);
  await rejectsWith(svc.listRepos(acme.id), "no_connection");

  const reqs = w.gh.requests.length;
  const last = await svc.disconnect(beta.id);
  assert.equal(last.remoteToken, "remains");
  assert.match(last.message!, /Authorized GitHub Apps/);
  // 取り消しの API（client secret が要る）は呼ばない
  assert.equal(w.gh.requests.length, reqs);
  assert.ok(n > 0);
  const raw = readFileSync(join(dir, REPO_CONNECTIONS_FILE), "utf8");
  assert.deepEqual(JSON.parse(raw), { version: 1, connections: [] });
  assert.deepEqual(leaks([raw], w.secrets()), []);
  await rejectsWith(svc.disconnect(beta.id), "no_connection");
  assertNoLeak(w, [...w.logs, JSON.stringify([first, last])], "log・応答");
});

test("保存: Gitea の接続と同じ file に並ぶ。account の無い古い形の file も読め、Gitea の側の書き換えで account は消えない", async (t) => {
  const w = world();
  const dir = newDir();
  // #226 の形（accounts が無い）の file
  const old = { version: 1, connections: [{ id: "gitea-aaaaaaaaaaaa", kind: "gitea", label: "alice@git.example.invalid", baseUrl: "https://git.example.invalid", owners: ["alice"], state: "ok", secret: { token: "fake-gitea-token-0001", tokenId: 7, tokenName: "bantou-x", username: "alice" } }] };
  writeFileSync(join(dir, REPO_CONNECTIONS_FILE), `${JSON.stringify(old, null, 2)}\n`, { mode: 0o644 });
  const svc = service(t, w, dir);
  assert.deepEqual(svc.list().map((c) => c.id), ["gitea-aaaaaaaaaaaa"]);
  assert.deepEqual(w.logs.filter((l) => l.includes("問題")), []);
  assert.equal(statSync(join(dir, REPO_CONNECTIONS_FILE)).mode & 0o777, 0o600);

  w.installations.alice = [inst(11, "acme")];
  const [acme] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11]);
  let f = fileOf(dir);
  assert.deepEqual(f.connections.map((c) => [c.id, c.kind]), [["gitea-aaaaaaaaaaaa", "gitea"], [acme.id, "github"]]);
  assert.deepEqual(f.connections[0], old.connections[0]);
  assert.equal(statSync(join(dir, REPO_CONNECTIONS_FILE)).mode & 0o777, 0o600);

  // Gitea の側の書き換え（別の store が同じ file を読んで書く）でも、GitHub の account は残る
  const store = createRepoConnectionStore(dir);
  store.markNeedsReauth("gitea-aaaaaaaaaaaa", "理由");
  f = fileOf(dir);
  assert.equal(f.accounts!.length, 1);
  assert.equal(f.accounts![0].secret.accessToken, w.pairs[0].access);
  // 読み戻し: 一覧・秘密の値・account の指し先
  assert.deepEqual(store.list().map((c) => [c.id, c.state]), [["gitea-aaaaaaaaaaaa", "needs-reauth"], [acme.id, "ok"]]);
  assert.equal(store.accountOf(acme.id), "github-user-1001");
  assert.equal(store.accountOf("gitea-aaaaaaaaaaaa"), undefined);
  assert.deepEqual(store.accounts(), [{ id: "github-user-1001", kind: "github", label: "alice", state: "ok" }]);
  assert.ok(!JSON.stringify([store.list(), store.accounts()]).includes(w.pairs[0].access));
  const svc2 = service(t, w, dir);
  assert.deepEqual(await svc2.listRepos(acme.id), []);
  // Gitea の接続を外しても、GitHub の account は残る
  await store.remove("gitea-aaaaaaaaaaaa");
  assert.equal(fileOf(dir).accounts!.length, 1);

  // batch: 途中で投げたら何も書かない
  const beforeRaw = readFileSync(join(dir, REPO_CONNECTIONS_FILE), "utf8");
  assert.throws(() => store.batch(() => {
    store.putAccount({ id: "github-user-9", kind: "github", label: "x", state: "ok" }, { accessToken: "fake-x" });
    throw new Error("途中の失敗");
  }), /途中の失敗/);
  assert.equal(readFileSync(join(dir, REPO_CONNECTIONS_FILE), "utf8"), beforeRaw);
  assert.deepEqual(store.accounts().map((a) => a.id), ["github-user-1001"]);

  // account の記録だけが無い file: 接続は needs-reauth で出る。同じ利用者の承認し直しで、同じ id のまま戻る
  const dir2 = newDir();
  const lost = fileOf(dir);
  delete lost.accounts;
  writeFileSync(join(dir2, REPO_CONNECTIONS_FILE), JSON.stringify(lost), { mode: 0o600 });
  const svc3 = service(t, w, dir2);
  assert.deepEqual(svc3.list().map((c) => [c.id, c.state, c.reason]), [[acme.id, "needs-reauth", "認証の記録が無い。接続し直しが要る"]]);
  await rejectsWith(svc3.listRepos(acme.id), "needs_reauth");
  await authorize(svc3, w, ALICE);
  assert.deepEqual(svc3.list(), [acme]);
  assert.deepEqual(await svc3.listRepos(acme.id), []);

  // 古い center（#226 の code）が書き戻した file: account も、接続の指し先も落ちている。ok のまま見せず、接続し直しの状態にする。
  // 承認し直して同じ org を選ぶと、同じ id のまま戻る
  const dir4 = newDir();
  const stripped = { version: 1, connections: fileOf(dir).connections.map(({ account: _a, ...c }) => c) };
  writeFileSync(join(dir4, REPO_CONNECTIONS_FILE), JSON.stringify(stripped), { mode: 0o600 });
  const svc5 = service(t, w, dir4);
  assert.deepEqual(svc5.list().map((c) => [c.id, c.state, c.reason]), [[acme.id, "needs-reauth", "認証の記録が無い。接続し直しが要る"]]);
  await rejectsWith(svc5.listRepos(acme.id), "needs_reauth");
  const flow5 = await authorize(svc5, w, ALICE);
  assert.equal(svc5.list()[0].state, "needs-reauth"); // 指し先が無いので、承認だけでは戻らない
  assert.deepEqual(await svc5.github.completeConnect(flow5, [11]), [acme]);
  assert.deepEqual(await svc5.listRepos(acme.id), []);

  // 壊れた account の入った file は上書きしない（token を失わない）
  const dir3 = newDir();
  const badRaw = JSON.stringify({ version: 1, connections: [], accounts: [{ id: "github-user-1", kind: "github", label: "x", state: "weird", secret: {} }] });
  writeFileSync(join(dir3, REPO_CONNECTIONS_FILE), badRaw, { mode: 0o600 });
  const svc4 = service(t, w, dir3);
  assert.ok(w.logs.some((l) => l.includes("1 件が不正")));
  await rejectsWith(svc4.github.completeConnect(await authorize(svc4, w, ALICE), [11]), "failed");
  assert.equal(readFileSync(join(dir3, REPO_CONNECTIONS_FILE), "utf8"), badRaw);
});

test("GraphQL: startGithubConnect・githubConnectStatus・completeGithubConnect・githubInstallations・addGithubInstallations・cancelGithubConnect と、種類を問わない口。応答・log に秘密の値が無い", async (t) => {
  const w = world();
  const dir = newDir();
  let app: GithubAppConfig | undefined;
  const svc = service(t, w, dir, { app: () => app });
  w.installations.alice = [inst(11, "acme"), inst(21, "picky", { selection: "selected" })];
  w.repos[11] = [{ name: "app", owner: { login: "acme" }, private: true, default_branch: "main" }];
  const schema = buildSchema();
  const seen: string[] = [];
  const exec = async (source: string, variableValues: Record<string, unknown> = {}) => {
    const r = await graphql({ schema, source, variableValues, contextValue: { services: { repo: svc, log: w.log }, launcher: false } });
    seen.push(JSON.stringify(r));
    return JSON.parse(JSON.stringify(r)) as { data?: Record<string, any> | null; errors?: { message: string; extensions?: Record<string, unknown> }[] };
  };
  const FLOW = "flowId state userCode verificationUri expiresAt installUrl login installations { installationId login acceptable reason connection } message";

  // 設定されていない center
  const none = await exec(`mutation { startGithubConnect { ${FLOW} } }`);
  assert.equal(none.errors?.[0].extensions?.code, "OPERATION_FAILED");
  assert.equal(none.errors?.[0].extensions?.repoCode, "failed");
  assert.match(none.errors![0].message, /GitHub App が設定されていない/);
  app = APP;

  const started = (await exec(`mutation { startGithubConnect { ${FLOW} } }`)).data!.startGithubConnect;
  assert.deepEqual(started, { flowId: started.flowId, state: "waiting", userCode: w.devices[0].userCode, verificationUri: "https://github.com/login/device", expiresAt: w.clock + 900_000, installUrl: "https://github.com/apps/bantou-test/installations/new", login: null, installations: null, message: null });
  const STATUS = `query($f: String!) { githubConnectStatus(flowId: $f) { ${FLOW} } }`;
  assert.equal((await exec(STATUS, { f: started.flowId })).data!.githubConnectStatus.state, "waiting");
  assert.equal((await exec(STATUS, { f: "nope" })).errors?.[0].extensions?.repoCode, "not_found");

  w.approve(started.userCode, ALICE);
  const st = await waitUntil("承認に気づく", async () => {
    const s = (await exec(STATUS, { f: started.flowId })).data!.githubConnectStatus;
    return s.state === "authorized" ? s : null;
  });
  assert.deepEqual(st, {
    flowId: started.flowId, state: "authorized", userCode: null, verificationUri: null, expiresAt: w.clock + GITHUB_AUTHORIZED_TTL_MS, installUrl: started.installUrl, login: "alice", message: null,
    installations: [
      { installationId: "11", login: "acme", acceptable: true, reason: null, connection: null },
      { installationId: "21", login: "picky", acceptable: false, reason: st.installations[1].reason, connection: null },
    ],
  });
  assert.match(st.installations[1].reason, /選んだリポジトリだけ/);

  const COMPLETE = "mutation($f: String!, $i: [String!]!) { completeGithubConnect(flowId: $f, installationIds: $i) { id kind label baseUrl owners state reason } }";
  const refused = await exec(COMPLETE, { f: started.flowId, i: ["21"] });
  assert.equal(refused.errors?.[0].extensions?.repoCode, "forbidden");
  assert.equal((await exec(COMPLETE, { f: started.flowId, i: ["1e3"] })).errors?.[0].extensions?.repoCode, "failed");
  const done = (await exec(COMPLETE, { f: started.flowId, i: ["11"] })).data!.completeGithubConnect;
  assert.deepEqual(done, [{ id: done[0].id, kind: "github", label: "acme", baseUrl: "https://github.com", owners: ["acme"], state: "ok", reason: null }]);
  const id = done[0].id as string;

  assert.deepEqual((await exec("{ repoConnections { id kind label state owners } }")).data, { repoConnections: [{ id, kind: "github", label: "acme", state: "ok", owners: ["acme"] }] });
  assert.deepEqual((await exec("query($c: String!) { repoConnectionRepos(connection: $c) { owner name private defaultBranch } }", { c: id })).data, { repoConnectionRepos: [{ owner: "acme", name: "app", private: true, defaultBranch: "main" }] });

  // 既に在る接続から org を足す
  w.installations.alice.push(inst(12, "beta"));
  const cands = (await exec("query($c: String!) { githubInstallations(connection: $c) { login installUrl installations { installationId login acceptable connection } } }", { c: id })).data!.githubInstallations;
  assert.deepEqual(cands, { login: "alice", installUrl: "https://github.com/apps/bantou-test/installations/new", installations: [{ installationId: "11", login: "acme", acceptable: true, connection: id }, { installationId: "21", login: "picky", acceptable: false, connection: null }, { installationId: "12", login: "beta", acceptable: true, connection: null }] });
  const added = (await exec("mutation($c: String!, $i: [String!]!) { addGithubInstallations(connection: $c, installationIds: $i) { id label state } }", { c: id, i: ["12"] })).data!.addGithubInstallations;
  assert.deepEqual(added, [{ id: added[0].id, label: "beta", state: "ok" }]);
  assert.equal((await exec("query($c: String!) { githubInstallations(connection: $c) { login } }", { c: "github-none" })).errors?.[0].extensions?.repoCode, "no_connection");

  // 取り消し
  const CANCEL = "mutation($f: String!) { cancelGithubConnect(flowId: $f) }";
  assert.deepEqual((await exec(CANCEL, { f: started.flowId })).data, { cancelGithubConnect: true });
  assert.deepEqual((await exec(CANCEL, { f: started.flowId })).data, { cancelGithubConnect: false });

  // 切断（種類を問わない口）
  const DISCONNECT = "mutation($id: String!) { disconnectRepoConnection(id: $id) { id removed remoteToken tokenName message } }";
  const d1 = (await exec(DISCONNECT, { id })).data!.disconnectRepoConnection;
  assert.deepEqual([d1.removed, d1.remoteToken, d1.tokenName], [true, "none", null]);
  const d2 = (await exec(DISCONNECT, { id: added[0].id })).data!.disconnectRepoConnection;
  assert.deepEqual([d2.removed, d2.remoteToken, d2.tokenName], [true, "remains", null]);
  assert.match(d2.message, /Authorized GitHub Apps/);

  // service の無い center
  const bare = await graphql({ schema, source: "mutation { startGithubConnect { flowId } }", contextValue: { services: {}, launcher: false } });
  assert.equal(bare.errors?.[0].extensions?.repoCode, "failed");

  // 応答に出てよいのは user code だけ（waiting の間。画面が利用者に見せる値）。token・device code は出ない。log には user code も出ない
  const tokens = [...w.pairs.flatMap((p) => [p.access, p.refresh]), ...w.devices.map((d) => d.deviceCode)];
  assert.deepEqual(leaks(seen, tokens), []);
  assertNoLeak(w, w.logs, "log");
});

test("MCP の道具: GitHub の接続の追加の道具は無い。一覧・リポジトリの一覧・切断は GitHub の接続でも動く", async (t) => {
  const w = world();
  const svc = service(t, w, newDir());
  w.installations.alice = [inst(11, "acme")];
  w.repos[11] = [{ name: "app", owner: { login: "acme" }, private: true, default_branch: "main" }];
  const [conn] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11]);
  const server = new McpServer({ name: "t", version: "0" });
  registerTools(server, { supervisor: { list: () => [] } as never, sessions: { list: () => [] } as never, remotes: {} as never, repo: svc });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const text = (r: unknown): string => (r as { content: { text: string }[] }).content[0].text;

  const names = (await client.listTools()).tools.map((x) => x.name);
  assert.deepEqual(names.filter((x) => x.startsWith("repo_")).sort(), ["repo_connection_list", "repo_connection_remove", "repo_connection_repos"]);
  assert.deepEqual(names.filter((x) => /github/i.test(x)), []);

  const list = text(await client.callTool({ name: "repo_connection_list", arguments: {} }));
  assert.deepEqual(JSON.parse(list), [conn]);
  const repos = text(await client.callTool({ name: "repo_connection_repos", arguments: { connection: conn.id } }));
  assert.deepEqual(JSON.parse(repos), [{ owner: "acme", name: "app", private: true, defaultBranch: "main" }]);
  const removed = text(await client.callTool({ name: "repo_connection_remove", arguments: { id: conn.id } }));
  assert.equal((JSON.parse(removed) as { remoteToken: string }).remoteToken, "remains");
  assertNoLeak(w, [list, repos, removed], "道具の出力");
  await client.close();
});

test("継ぎ目: GitHub の provider の認証で、置き場（RepoLayout.cloneInto）が取得できる。置き場の設定に token が残らない", async (t) => {
  try {
    await run("git", ["--version"]);
  } catch {
    t.skip("git が無い");
    return;
  }
  const { createRepoLayout } = await import("../src/project-repo/layout.js");
  const work = join(root, `seam-${++dirSeq}`);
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

  // GitHub の web の代わりの、手元の HTTP の server（git の取得だけ。Basic 認証で token を確かめる）
  const seen: (string | undefined)[] = [];
  let expected = "";
  const http = createServer((req, res) => {
    const m = /^\/acme\/seam\.git\/(.*)$/.exec(new URL(req.url ?? "/", "http://x").pathname);
    seen.push(req.headers.authorization);
    if (!m) { res.writeHead(404); res.end(); return; }
    if (req.headers.authorization !== expected) { res.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' }); res.end(); return; }
    const file = normalize(join(bare, m[1]));
    if (!file.startsWith(bare) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => { http.close(() => r()); http.closeAllConnections(); }));
  const webBase = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const w = world();
  w.web = webBase;
  const svc = service(t, w, newDir(), { webBase });
  w.installations.alice = [inst(11, "acme")];
  const [conn] = await svc.github.completeConnect(await authorize(svc, w, ALICE), [11]);
  assert.equal(conn.baseUrl, webBase);
  const token = w.pairs[0].access;
  expected = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  const provider = svc.connections.provider("github");
  assert.ok(provider);

  const project = join(work, "project");
  mkdirSync(project);
  // provider の認証（環境変数の credential helper）が、置き場の取得（clone と fetch）で消されずに効く
  await createRepoLayout().cloneInto(project, await provider.gitAuth(conn.id, { owner: "acme", name: "seam" }));
  assert.equal(readFileSync(join(project, "repo", "main", "README.md"), "utf8"), "seam\n");
  assert.ok(seen.includes(expected));
  const config = readFileSync(join(project, "repo", ".bare", "config"), "utf8");
  assert.ok(!config.includes(token));
  assert.ok(!/credential|extraheader/i.test(config));
});
