// #229: the center's repository connections in the settings (center → リポジトリ): the list, Gitea (password / code), GitHub (the
// device flow and the orgs), adding an org, and removing. GitHub and Gitea themselves are the mock's fields.
import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type M = {
  center: { enabled: boolean };
  calls: { cmd: string; args: unknown }[];
  repoConnections: Record<string, unknown>[] | null;
  giteaConnectError: { message: string; repoCode: string } | null;
  giteaRemaining: { remainingToken: string; message: string } | null;
  giteaCalls: Record<string, unknown>[];
  githubStartError: string | null;
  githubFlow: Record<string, unknown> | null;
  githubCandidates: Record<string, unknown>[];
  githubInstallationsError: { message: string; repoCode: string } | null;
  githubStatusReads: number;
  githubCancelled: string[];
  githubCompleted: Record<string, unknown>[];
  repoDisconnectResults: Record<string, unknown>;
};
const seedMock = (page: Page, more: Partial<M>) =>
  page.addInitScript((x) => {
    const m = (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__;
    Object.assign(m, x);
    m.center.enabled = true;
  }, more);
const mock = <T, A = undefined>(page: Page, fn: (m: M, a: A) => T, arg?: A) =>
  page.evaluate(([f, a]) => new Function("m", "a", `return (${f})(m, a)`)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const) as Promise<T>;

const GITEA = { id: "g1", kind: "gitea", label: "alice@gitea.example.com", baseUrl: "https://gitea.example.com", owners: ["alice", "team"], state: "ok", reason: null };
const GITHUB = { id: "h1", kind: "github", label: "acme", baseUrl: "https://github.com", owners: ["acme"], state: "ok", reason: null };
const STALE = { id: "h2", kind: "github", label: "old-org", baseUrl: "https://github.com", owners: ["old-org"], state: "needs-reauth", reason: "承認の期限が切れた" };
const CANDIDATES = [
  { installationId: "11", login: "acme", acceptable: true, reason: null, connection: null },
  { installationId: "12", login: "picky", acceptable: false, reason: "「選んだリポジトリだけ」の install は受けられない（All repositories に変える）", connection: null },
  { installationId: "13", login: "alice", acceptable: false, reason: "個人の account は扱わない（org だけ）", connection: null },
  { installationId: "14", login: "frozen", acceptable: false, reason: "install が止められている", connection: null },
];
const PASSWORD = "S3cret-Passw0rd-e2e";

async function openRepoTab(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: "リポジトリ", exact: true }).click();
  const section = page.getByTestId("center-repo-section");
  await expect(section.getByTestId("repo-connections")).toHaveAttribute("data-state", "ready");
  return section;
}
/** Nothing the screen keeps holds the value (the stores of the page; the inputs are checked where they are). */
const kept = (page: Page, value: string) =>
  page.evaluate((v) => [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.body.innerHTML].some((t) => t.includes(v)), value);

test("the list: kind, name and state (接続し直しが要る with its reason); removing says what happened on the other side", async ({ page }) => {
  await seedMock(page, {
    repoConnections: [GITEA, GITHUB, STALE],
    repoDisconnectResults: { g1: { remoteToken: "remains", tokenName: "bantou-center-1", message: "Gitea の 設定 → アプリケーション で消す" }, h1: { remoteToken: "remains", message: "GitHub の Settings → Applications → Authorized GitHub Apps で取り消す" } },
  });
  const section = await openRepoTab(page);
  const row = (id: string) => section.getByTestId(`repo-connection-${id}`);
  await expect(row("g1").getByTestId("repo-connection-kind")).toHaveText("Gitea");
  await expect(row("g1").getByTestId("repo-connection-label")).toHaveText("alice@gitea.example.com");
  await expect(row("g1").getByTestId("repo-connection-state")).toHaveText("接続済み");
  await expect(row("h1").getByTestId("repo-connection-kind")).toHaveText("GitHub");
  await expect(row("h1").getByTestId("repo-connection-add-org")).toBeVisible();
  await expect(row("h2").getByTestId("repo-connection-state")).toHaveText("接続し直しが要る: 承認の期限が切れた");
  await expect(row("h2").getByTestId("repo-connection-reauth")).toBeVisible();
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-connections-list.png"), fullPage: true });

  // Gitea: the token on the Gitea side could not be removed: its name and what to do
  await row("g1").getByTestId("repo-connection-remove").click();
  await expect(section.getByTestId("repo-connection-remove-confirm")).toContainText("alice@gitea.example.com");
  await section.getByTestId("repo-connection-remove-cancel").click();
  await expect(row("g1")).toBeVisible();
  await row("g1").getByTestId("repo-connection-remove").click();
  await section.getByTestId("repo-connection-remove-ok").click();
  await expect(row("g1")).toHaveCount(0);
  await expect(section.getByTestId("repo-connections-result")).toContainText("token「bantou-center-1」は消せずに残っている");
  await expect(section.getByTestId("repo-connections-result")).toContainText("Gitea の 設定 → アプリケーション で消す");
  // GitHub: the authorization stays on GitHub, with the center's sentence
  await row("h1").getByTestId("repo-connection-remove").click();
  await section.getByTestId("repo-connection-remove-ok").click();
  await expect(row("h1")).toHaveCount(0);
  await expect(section.getByTestId("repo-connections-result")).toContainText("GitHub の側の承認は残っている");
  await expect(section.getByTestId("repo-connections-result")).toContainText("Authorized GitHub Apps で取り消す");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-connections-removed.png"), fullPage: true });
  expect(await mock(page, (m) => m.repoConnections?.map((c) => c.id))).toEqual(["h2"]);
});

test("Gitea: a refusal shows the center's reason and empties the password and the code; then it connects, and nothing keeps the password", async ({ page }) => {
  await seedMock(page, { repoConnections: [], giteaConnectError: { message: "ID・パスワード・コードのどれかが違う", repoCode: "forbidden" } });
  const section = await openRepoTab(page);
  await expect(section.getByTestId("repo-connections-empty")).toBeVisible();
  await section.getByTestId("repo-add-gitea").click();
  const form = page.getByTestId("repo-gitea-form");
  await expect(form.getByTestId("repo-gitea-submit")).toBeDisabled();
  await form.getByTestId("repo-gitea-url").fill("https://gitea.example.com");
  await form.getByTestId("repo-gitea-username").fill("alice");
  await form.getByTestId("repo-gitea-password").fill(PASSWORD);
  await expect(form.getByTestId("repo-gitea-password")).toHaveAttribute("type", "password");
  // the code is 6 digits when given
  await form.getByTestId("repo-gitea-otp").fill("12");
  await expect(form.getByTestId("repo-gitea-submit")).toBeDisabled();
  await form.getByTestId("repo-gitea-otp").fill("123456");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-gitea-form.png"), fullPage: true });
  await form.getByTestId("repo-gitea-submit").click();
  await expect(form.getByTestId("repo-gitea-error")).toHaveText("ID・パスワード・コードのどれかが違う");
  await expect(form.getByTestId("repo-gitea-password")).toHaveValue("");
  await expect(form.getByTestId("repo-gitea-otp")).toHaveValue("");
  // the URL and the ID stay, to try again
  await expect(form.getByTestId("repo-gitea-url")).toHaveValue("https://gitea.example.com");
  await expect(form.getByTestId("repo-gitea-username")).toHaveValue("alice");
  expect(await kept(page, PASSWORD)).toBe(false);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-gitea-refused.png"), fullPage: true });

  // again, without a code; the old token could not be removed on the Gitea side: said with its name
  await mock(page, (m) => {
    m.giteaConnectError = null;
    m.giteaRemaining = { remainingToken: "bantou-center-0", message: "Gitea の 設定 → アプリケーション で消す" };
  });
  await form.getByTestId("repo-gitea-password").fill(PASSWORD);
  await form.getByTestId("repo-gitea-submit").click();
  await expect(page.getByTestId("repo-connect-dialog")).toHaveCount(0);
  await expect(section.getByTestId("repo-connection-gitea-alice").getByTestId("repo-connection-label")).toHaveText("alice@gitea.example.com");
  await expect(section.getByTestId("repo-connections-result")).toContainText("「alice@gitea.example.com」を接続した");
  await expect(section.getByTestId("repo-connections-result")).toContainText("前の token「bantou-center-0」は Gitea の側に残っている");
  expect(await kept(page, PASSWORD)).toBe(false);
  // sent to the center twice, as variables; the second without a code
  const calls = await mock(page, (m) => m.giteaCalls);
  expect(calls).toEqual([
    { baseUrl: "https://gitea.example.com", username: "alice", password: PASSWORD, otp: "123456" },
    { baseUrl: "https://gitea.example.com", username: "alice", password: PASSWORD, otp: null },
  ]);
  // the document itself never carries the value
  const docs = await mock(page, (m) => m.calls.filter((c) => c.cmd === "center_graphql_fetch").map((c) => JSON.parse((c.args as { body: string }).body).query as string));
  expect(docs.some((q) => q.includes("ConnectGitea"))).toBe(true);
  expect(docs.some((q) => q.includes(PASSWORD))).toBe(false);
});

test("GitHub: the code and the URLs, waiting, then the orgs (unacceptable ones off with their reason), 再読み込み, and the connection", async ({ page }) => {
  await seedMock(page, { repoConnections: [] });
  const section = await openRepoTab(page);
  await section.getByTestId("repo-add-github").click();
  const gh = page.getByTestId("repo-github");
  await expect(gh).toHaveAttribute("data-state", "waiting");
  await expect(gh.getByTestId("repo-github-code")).toHaveText("WDJB-MJHT");
  await expect(gh.getByTestId("repo-github-url")).toHaveText("https://github.com/login/device");
  await expect(gh.getByTestId("repo-github-install-url")).toHaveText("https://github.com/apps/bantou-e2e/installations/new");
  await expect(gh.getByTestId("repo-github-remaining")).toBeVisible();
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-github-waiting.png"), fullPage: true });
  // the links open in the user's browser by the app (not inside the window)
  await gh.getByTestId("repo-github-url").click();
  await gh.getByTestId("repo-github-install-url").click();
  await expect.poll(() => mock(page, (m) => m.calls.filter((c) => c.cmd === "plugin:shell|open").map((c) => (c.args as { path: string }).path))).toEqual(["https://github.com/login/device", "https://github.com/apps/bantou-e2e/installations/new"]);
  // the state is read while it waits
  await expect.poll(() => mock(page, (m) => m.githubStatusReads), { timeout: 15_000 }).toBeGreaterThan(0);

  // authorized on GitHub: the orgs
  await mock(page, (m, c) => {
    m.githubFlow!.state = "authorized";
    m.githubFlow!.login = "alice";
    m.githubCandidates = c.slice(1);
  }, CANDIDATES);
  await expect(gh).toHaveAttribute("data-state", "authorized", { timeout: 15_000 });
  await expect(gh.getByTestId("repo-github-state")).toHaveText("GitHub の利用者 alice で承認された");
  await expect(gh.getByTestId("repo-github-code")).toHaveCount(0);
  for (const [login, reason] of [["picky", "選んだリポジトリだけ"], ["alice", "個人の account"], ["frozen", "止められている"]] as const) {
    const item = gh.getByTestId(`repo-github-installation-${login}`);
    await expect(item).toHaveAttribute("data-acceptable", "false");
    await expect(item).toContainText(`選べない: `);
    await expect(item).toContainText(reason);
    await expect(item.getByRole("checkbox")).toBeDisabled();
  }
  await expect(gh.getByTestId("repo-github-complete")).toBeDisabled();
  // once authorized the state is not read by itself any more (each read asks GitHub): only 再読み込み reads
  const reads = await mock(page, (m) => m.githubStatusReads);
  await page.waitForTimeout(4_000);
  expect(await mock(page, (m) => m.githubStatusReads)).toBe(reads);
  // the app was installed on the org in the browser: read again
  await mock(page, (m, c) => void (m.githubCandidates = c), CANDIDATES);
  await gh.getByTestId("repo-github-reload").click();
  const acme = gh.getByTestId("repo-github-installation-acme");
  await expect(acme).toHaveAttribute("data-acceptable", "true");
  await acme.getByRole("checkbox").click();
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-github-orgs.png"), fullPage: true });
  await gh.getByTestId("repo-github-complete").click();
  await expect(page.getByTestId("repo-connect-dialog")).toHaveCount(0);
  await expect(section.getByTestId("repo-connection-gh-acme").getByTestId("repo-connection-label")).toHaveText("acme");
  await expect(section.getByTestId("repo-connections-result")).toHaveText("GitHub の acme を接続した");
  const done = await mock(page, (m) => ({ completed: m.githubCompleted, cancelled: m.githubCancelled }));
  expect(done.completed.map((c) => c.installationIds)).toEqual([["11"]]);
  expect(done.cancelled).toEqual([]); // a finished flow is not cancelled
});

test("GitHub: closing the dialog cancels the flow; an expired code can be started again; a center without the GitHub App says so", async ({ page }) => {
  await seedMock(page, { repoConnections: [] });
  const section = await openRepoTab(page);
  await section.getByTestId("repo-add-github").click();
  const gh = page.getByTestId("repo-github");
  await expect(gh).toHaveAttribute("data-state", "waiting");
  const first = await mock(page, (m) => m.githubFlow!.flowId as string);
  await gh.getByTestId("repo-github-cancel").click();
  await expect(page.getByTestId("repo-connect-dialog")).toHaveCount(0);
  await expect.poll(() => mock(page, (m) => m.githubCancelled)).toEqual([first]);
  // after the close nothing reads the flow any more
  const reads = await mock(page, (m) => m.githubStatusReads);
  await page.waitForTimeout(4_000);
  expect(await mock(page, (m) => m.githubStatusReads)).toBe(reads);

  // the code ran out: the reason, and 「やり直す」 gives a new code
  await section.getByTestId("repo-add-github").click();
  await expect(gh).toHaveAttribute("data-state", "waiting");
  await mock(page, (m) => {
    m.githubFlow!.state = "expired";
    m.githubFlow!.message = "device flow のコードの期限が切れた（始めからやり直す）";
  });
  await expect(gh).toHaveAttribute("data-state", "expired", { timeout: 15_000 });
  await expect(gh.getByTestId("repo-github-state")).toContainText("コードの期限が切れた");
  await expect(gh.getByTestId("repo-github-code")).toHaveCount(0);
  await gh.getByTestId("repo-github-retry").click();
  await expect(gh).toHaveAttribute("data-state", "waiting");
  // the center lost the flow (it restarted): said, and it can be started again
  await mock(page, (m) => void (m.githubFlow = null));
  await expect(gh.getByTestId("repo-github-lost")).toBeVisible({ timeout: 15_000 });
  await expect(gh.getByTestId("repo-github-retry")).toBeVisible();
  await gh.getByTestId("repo-github-cancel").click();

  // the GitHub App is not set on the center: its sentence as it is
  await mock(page, (m) => void (m.githubStartError = "GitHub App が設定されていない（center の config の github.clientId・github.appSlug）"));
  await section.getByTestId("repo-add-github").click();
  await expect(gh.getByTestId("repo-github-error")).toHaveText("GitHub App が設定されていない（center の config の github.clientId・github.appSlug）");
  await expect(gh.getByTestId("repo-github-code")).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-github-not-configured.png"), fullPage: true });
});

test("GitHub: 「org を足す」 reads the same user's orgs without a new code; when the center asks for a new authorization the flow starts", async ({ page }) => {
  await seedMock(page, { repoConnections: [GITHUB], githubCandidates: [{ ...CANDIDATES[0], connection: "h1" }, { installationId: "21", login: "beta", acceptable: true, reason: null, connection: null }, CANDIDATES[1]!] });
  const section = await openRepoTab(page);
  await section.getByTestId("repo-connection-h1").getByTestId("repo-connection-add-org").click();
  const gh = page.getByTestId("repo-github");
  await expect(gh).toHaveAttribute("data-state", "installations");
  await expect(gh.getByTestId("repo-github-login")).toHaveText("GitHub の利用者 alice で見える org");
  await expect(gh.getByTestId("repo-github-code")).toHaveCount(0);
  // where the GitHub App is put on the org to add (the center tells it with the orgs)
  await expect(gh.getByTestId("repo-github-install-url")).toHaveText("https://github.com/apps/bantou-e2e/installations/new");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-github-add-org.png"), fullPage: true, animations: "disabled" });
  await expect(gh.getByTestId("repo-github-installation-acme")).toContainText("接続済み");
  await expect(gh.getByTestId("repo-github-installation-picky").getByRole("checkbox")).toBeDisabled();
  await gh.getByTestId("repo-github-installation-beta").getByRole("checkbox").click();
  await gh.getByTestId("repo-github-complete").click();
  await expect(section.getByTestId("repo-connection-gh-beta")).toBeVisible();
  expect(await mock(page, (m) => m.githubCompleted)).toEqual([{ connection: "h1", installationIds: ["21"] }]);

  // the user's authorization ran out: the center says so, and the flow (a new code) starts by itself
  await mock(page, (m) => void (m.githubInstallationsError = { message: "接続し直しが要る", repoCode: "needs_reauth" }));
  await section.getByTestId("repo-connection-h1").getByTestId("repo-connection-add-org").click();
  await expect(gh).toHaveAttribute("data-state", "waiting");
  await expect(gh.getByTestId("repo-github-note")).toHaveText("接続し直しが要るので、GitHub での承認からやり直す");
  await expect(gh.getByTestId("repo-github-code")).toHaveText("WDJB-MJHT");
});

test("narrow (390px): the list and the GitHub flow fit the width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await seedMock(page, { repoConnections: [GITEA, STALE] });
  const section = await openRepoTab(page);
  const fits = (testid: string) => page.getByTestId(testid).evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  expect(await fits("repo-connections")).toBe(true);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-connections-narrow.png"), fullPage: true });
  await section.getByTestId("repo-connection-h2").getByTestId("repo-connection-reauth").click();
  const gh = page.getByTestId("repo-github");
  await expect(gh).toHaveAttribute("data-state", "waiting");
  expect(await fits("repo-github")).toBe(true);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-github-narrow.png"), fullPage: true });
  // 接続し直す: authorized again = the user's connections are back (the center saves the token then); closing needs no org
  await mock(page, (m) => {
    m.githubFlow!.state = "authorized";
    m.githubFlow!.login = "alice";
    m.repoConnections = m.repoConnections!.map((c) => ({ ...c, state: "ok", reason: null }));
  });
  await expect(gh.getByTestId("repo-github-restored")).toBeVisible({ timeout: 15_000 });
  await gh.getByTestId("repo-github-cancel").click();
  await expect(section.getByTestId("repo-connection-h2").getByTestId("repo-connection-state")).toHaveText("接続済み");
});
