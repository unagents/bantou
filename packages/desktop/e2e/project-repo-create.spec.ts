// #229: the create dialog's repository choice (既存 / 新規 / まだ用意しない), the project settings' read-only repository, and the
// first run's connection step. The center's connections are the mock's (`repoConnections`; null = a center before them).
import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type M = {
  center: { enabled: boolean };
  agentsV2: boolean;
  agentLoginSupported: boolean;
  namedAgents: Record<string, unknown>[] | null;
  centerAgents: Record<string, unknown>[];
  pickedDirectory: string | null;
  repoConnections: Record<string, unknown>[] | null;
  repoRepos: Record<string, unknown>;
  createRepositories: { repository: unknown; path: unknown }[];
  createRepoError: { message: string; repoCode: string } | null;
  createAgentIds: unknown[];
};
/** A reload throws the in-page mock away, so the state goes in as an init script (after the mock bundle, before the app). */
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
const REPOS = {
  g1: [{ owner: "team", name: "web", private: true, defaultBranch: "main" }, { owner: "alice", name: "notes", private: false, defaultBranch: null }],
  h1: [{ owner: "acme", name: "api", private: true, defaultBranch: "main" }],
  h2: { message: "接続し直しが要る（承認の期限が切れた）", repoCode: "needs_reauth" },
};

async function openAdd(page: Page) {
  await page.goto("/");
  await page.getByTestId("open-add-session").click();
  const dlg = page.getByTestId("add-dialog");
  await expect(dlg).toBeVisible();
  return dlg;
}
const mode = (page: Page, label: string) => page.getByTestId("add-repo-mode").getByText(label, { exact: true });

test("no connection: the folder field is gone, まだ用意しない is chosen and creates; 既存 / 新規 lead to the connections", async ({ page }) => {
  await seedMock(page, { repoConnections: [] });
  const dlg = await openAdd(page);
  await expect(dlg.getByTestId("add-repo-mode")).toBeVisible();
  await expect(dlg.getByTestId("add-folder")).toHaveCount(0);
  await expect(dlg.getByTestId("add-repo-mode").getByRole("radio", { name: "まだ用意しない" })).toBeChecked();
  await dlg.getByTestId("add-name").fill("proj-1");
  await expect(dlg.getByTestId("add-create")).toBeEnabled();

  for (const label of ["既存のリポジトリから選ぶ", "新規に作る"]) {
    await mode(page, label).click();
    await expect(dlg.getByTestId("add-repo-none")).toBeVisible();
    await expect(dlg.getByTestId("add-create")).toBeDisabled();
    await expect(dlg.getByTestId("add-repo-block")).toContainText("接続が無い");
  }
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-create-no-connection.png"), fullPage: true });
  // the hint opens the connections (the same list as the settings), over the dialog
  await dlg.getByTestId("add-repo-open-connections").click();
  const conns = page.getByTestId("repo-connections-dialog");
  await expect(conns.getByTestId("repo-add-github")).toBeVisible();
  await expect(conns.getByTestId("repo-add-gitea")).toBeVisible();
  await expect(conns.getByTestId("repo-connections-empty")).toBeVisible();
  // a Gitea is connected from there (the form over the connections over the create dialog)
  await conns.getByTestId("repo-add-gitea").click();
  const form = page.getByTestId("repo-gitea-form");
  await form.getByTestId("repo-gitea-url").fill("https://gitea.example.com");
  await form.getByTestId("repo-gitea-username").fill("alice");
  await form.getByTestId("repo-gitea-password").fill("pw-e2e");
  await form.getByTestId("repo-gitea-submit").click();
  await expect(conns.getByTestId("repo-connection-gitea-alice")).toBeVisible();
  await conns.getByTestId("repo-connections-close").click();
  await expect(conns).toHaveCount(0);
  await expect(dlg.getByTestId("add-name")).toHaveValue("proj-1"); // what was typed is still there
  // the create dialog has the new connection at once: the hint is gone, and its one owner is the destination
  await expect(dlg.getByTestId("add-repo-none")).toHaveCount(0);
  await expect(dlg.getByTestId("add-repo-target")).toContainText("Gitea alice@gitea.example.com / alice");
  await expect(dlg.getByTestId("add-create")).toBeEnabled();

  await mode(page, "まだ用意しない").click();
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  await expect(sideRow(page, "proj-1")).toBeVisible();
  // nothing is said about the repository (the center makes a local git), and no folder is sent
  expect(await mock(page, (m) => m.createRepositories)).toEqual([{ path: null }]);

  // the project settings show the path and the repository, read-only
  await page.locator("[data-testid=session-settings-open][data-name=proj-1]").click();
  const gear = page.getByTestId("settings-dialog");
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "local");
  await expect(gear.getByTestId("settings-repository-line")).toHaveText("ローカル git");
  await expect(gear.getByTestId("settings-project-path")).not.toBeEmpty();
  await expect(gear.getByTestId("settings-path")).toHaveCount(0);
});

test("既存: every connection's repositories in one list, narrowed by typing; one unreadable connection is said, the rest stays", async ({ page }) => {
  await seedMock(page, { repoConnections: [GITEA, GITHUB, STALE], repoRepos: REPOS });
  const dlg = await openAdd(page);
  await dlg.getByTestId("add-name").fill("proj-2");
  await mode(page, "既存のリポジトリから選ぶ").click();
  const list = dlg.getByTestId("add-repo-list");
  await expect(list.getByRole("option")).toHaveCount(3);
  await expect(dlg.getByTestId("add-repo-error")).toContainText("GitHub old-org: 接続し直しが要る");
  await expect(dlg.getByTestId("add-create")).toBeDisabled();
  await expect(dlg.getByTestId("add-repo-block")).toHaveText("リポジトリを選ぶと作成できる");
  await dlg.getByTestId("add-repo-filter").fill("acme");
  await expect(list.getByRole("option")).toHaveCount(1);
  await dlg.getByTestId("add-repo-filter").fill("zzz");
  await expect(dlg.getByTestId("add-repo-empty")).toHaveText("当てはまるリポジトリが無い");
  await dlg.getByTestId("add-repo-filter").fill("");
  await dlg.getByTestId("add-repo-row-team/web").click();
  await expect(dlg.getByTestId("add-repo-row-team/web")).toHaveAttribute("data-picked", "true");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-create-existing.png"), fullPage: true });
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect(await mock(page, (m) => m.createRepositories)).toEqual([{ repository: { mode: "existing", connection: "g1", owner: "team", name: "web" }, path: null }]);

  await page.locator("[data-testid=session-settings-open][data-name=proj-2]").click();
  const gear = page.getByTestId("settings-dialog");
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "gitea");
  await expect(gear.getByTestId("settings-repository-line")).toContainText("Gitea（alice@gitea.example.com）");
  await expect(gear.getByTestId("settings-repository-line")).toContainText("team/web");
  await expect(gear.getByTestId("settings-path")).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-project-settings.png"), fullPage: true });
});

test("新規: the destination, the name (the session's until typed over), private by default; the center's refusal is shown", async ({ page }) => {
  const agent = { id: "a1", name: "claude", kind: "claude", path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
  await seedMock(page, { repoConnections: [GITEA, STALE], repoRepos: REPOS, agentsV2: true, agentLoginSupported: true, namedAgents: [agent] });
  const dlg = await openAdd(page);
  await dlg.getByTestId("add-name").fill("proj-3");
  await mode(page, "新規に作る").click();
  await expect(dlg.getByTestId("add-repo-name")).toHaveValue("proj-3");
  await expect(dlg.getByTestId("add-repo-private")).toBeChecked();
  await expect(dlg.getByTestId("add-repo-block")).toHaveText("作る先を選ぶと作成できる");
  await dlg.getByTestId("add-repo-target").click();
  // a connection that needs a new login is listed, and cannot be chosen
  await expect(page.getByRole("option", { name: /old-org/ })).toHaveAttribute("data-disabled", "");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-create-new-targets.png"), fullPage: true });
  await page.getByRole("option", { name: "Gitea alice@gitea.example.com / team" }).click();
  await expect(dlg.getByTestId("add-create")).toBeEnabled();

  // refused by the center: its sentence, with what to do
  await mock(page, (m) => void (m.createRepoError = { message: "team/proj-3 は既に在る", repoCode: "exists" }));
  await dlg.getByTestId("add-create").click();
  await expect(dlg.getByTestId("add-action-error")).toHaveText("team/proj-3 は既に在る");
  await mock(page, (m) => void (m.createRepoError = { message: "token が効かない", repoCode: "needs_reauth" }));
  await dlg.getByTestId("add-create").click();
  await expect(dlg.getByTestId("add-action-error")).toContainText("接続し直しが要る");
  await expect(dlg.getByTestId("add-action-error")).toContainText("token が効かない");

  await mock(page, (m) => void (m.createRepoError = null));
  await dlg.getByTestId("add-repo-name").fill("proj-3-repo");
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  const sent = await mock(page, (m) => ({ repos: m.createRepositories, agents: m.createAgentIds }));
  expect(sent.repos.at(-1)).toEqual({ repository: { mode: "new", connection: "g1", owner: "team", name: "proj-3-repo", private: true }, path: null });
  expect(sent.agents.at(-1)).toBe("a1"); // with a named agent the same choice goes along
});

test("a center before the repositories: the dialog is as it was (the folder field, no choice), and the folder is sent", async ({ page }) => {
  const dlg = await openAdd(page);
  await expect(dlg.getByTestId("add-folder")).toBeVisible();
  await expect(dlg.getByTestId("add-repo-mode")).toHaveCount(0);
  await dlg.getByTestId("add-name").fill("proj-old");
  // the folder is still chosen here, and sent
  await mock(page, (m) => void (m.pickedDirectory = "/Users/me/work/proj-old"));
  await dlg.getByTestId("add-folder").click();
  await expect(dlg.getByTestId("add-folder")).toHaveValue("/Users/me/work/proj-old");
  await dlg.getByTestId("add-create").click();
  await expect(dlg).toBeHidden();
  expect(await mock(page, (m) => m.createRepositories)).toEqual([{ path: "/Users/me/work/proj-old" }]);
  // the project settings keep the folder field, and the center's settings have no 「リポジトリ」 tab
  await page.locator("[data-testid=session-settings-open][data-name=proj-old]").click();
  const gear = page.getByTestId("settings-dialog");
  await expect(gear.getByTestId("settings-path")).toHaveValue("/Users/me/work/proj-old");
  await expect(gear.getByTestId("settings-repository")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-tabs").getByRole("tab", { name: "エージェント", exact: true })).toBeVisible();
  await expect(page.getByTestId("center-tabs").getByRole("tab", { name: "リポジトリ", exact: true })).toHaveCount(0);
});

test("first run: after the agent is added the connections are offered once, and can be skipped; not again with an agent", async ({ page }) => {
  await seedMock(page, { repoConnections: [], agentsV2: true, agentLoginSupported: true, namedAgents: [] });
  await page.goto("/");
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  await page.getByTestId("wizard-next").click();
  await page.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  await page.getByTestId("wizard-close-login").click();
  await expect(wiz).toHaveCount(0);
  const step = page.getByTestId("repo-connections-dialog");
  await expect(step).toHaveAttribute("data-first-run", "true");
  await expect(step.getByTestId("repo-add-github")).toBeVisible();
  await expect(step.getByTestId("repo-add-gitea")).toBeVisible();
  await expect(step.getByTestId("repo-connections-close")).toHaveText("あとで（接続せずに進む）");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-first-run.png"), fullPage: true });
  await step.getByTestId("repo-connections-close").click();
  await expect(step).toHaveCount(0);
  // skipped: a project can still be made
  await expect(page.getByTestId("open-add-session")).toBeEnabled();

  // the next launch (an agent is there, still no connection): nothing opens by itself
  const agent = { id: "a1", name: "claude", kind: "claude", path: null, version: null, versionReason: null, warning: null, login: "OK", isDefault: false, sessions: [], sessionCount: 0 };
  await seedMock(page, { repoConnections: [], agentsV2: true, agentLoginSupported: true, namedAgents: [agent] });
  await page.reload();
  await expect(page.getByTestId("open-add-session")).toBeEnabled();
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("repo-connections-dialog")).toHaveCount(0);
});
