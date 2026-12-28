// #229: the project settings' 付け替え (a local git goes to a new repository at a connection) and the state of a session on its way
// to the new layout (`repositoryMigration`: prepared / blocked), also as the session list's mark.
import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, sideRow, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

test.use({ seed: boardSeed });

type Refusal = { message: string; repoCode: string };
type M = {
  center: { enabled: boolean };
  repoConnections: Record<string, unknown>[] | null;
  sessionRepositories: Record<string, unknown>;
  repoMigrations: Record<string, { state: string; reason: string | null }> | null;
  publishError: Refusal | null;
  publishHold: boolean;
  publishCalls: Record<string, unknown>[];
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
const STALE = { id: "h2", kind: "github", label: "old-org", baseUrl: "https://github.com", owners: ["old-org"], state: "needs-reauth", reason: "承認の期限が切れた" };
const LOCAL = { layout: 1, ref: { kind: "local", connection: null, owner: null, name: null } };
const REMOTE = { layout: 1, ref: { kind: "gitea", connection: "g1", owner: "team", name: "web" } };

async function openGear(page: Page, name: string) {
  await page.goto("/");
  await expect(sideRow(page, name)).toBeVisible();
  await page.locator(`[data-testid=session-settings-open][data-name=${name}]`).click();
  const gear = page.getByTestId("settings-dialog");
  await expect(gear).toBeVisible();
  return gear;
}

test("付け替え: the destination, the name and private; the confirm says what happens; it runs once and the repository's lines change", async ({ page }) => {
  await seedMock(page, { repoConnections: [GITEA, STALE], sessionRepositories: { careery: LOCAL } });
  const gear = await openGear(page, "careery");
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "local");
  await gear.getByTestId("settings-publish-open").click();
  const form = gear.getByTestId("settings-publish-form");
  await expect(form.getByTestId("settings-publish-name")).toHaveValue("careery");
  await expect(form.getByTestId("settings-publish-private")).toBeChecked();
  // two owners that are fine: none is chosen for the user
  await expect(form.getByTestId("settings-publish-block")).toHaveText("付け替え先を選ぶ");
  await expect(form.getByTestId("settings-publish-next")).toBeDisabled();
  await form.getByTestId("settings-publish-target").click();
  // a connection that needs a new login is listed, and cannot be chosen
  await expect(page.getByRole("option", { name: /old-org/ })).toHaveAttribute("data-disabled", "");
  await page.getByRole("option", { name: "Gitea alice@gitea.example.com / team" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await form.getByTestId("settings-publish-name").fill("careery-repo");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-form.png"), fullPage: true, animations: "disabled" });
  await form.getByTestId("settings-publish-next").click();

  // the confirm: where, and plainly what will happen; nothing was sent yet
  const confirm = gear.getByTestId("settings-publish-confirm");
  await expect(confirm).toContainText("Gitea alice@gitea.example.com / team/careery-repo（private）へ付け替えますか");
  await expect(confirm).toContainText("付け替え先に新しいリポジトリを作り、今の全部の branch と tag を送る");
  await expect(confirm).toContainText("プロジェクトの名前・フォルダ・会話は変わらない");
  await expect(confirm).toContainText("この画面からは元（ローカル git）へ戻せない");
  expect(await mock(page, (m) => m.publishCalls.length)).toBe(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-confirm.png"), fullPage: true });
  // やめる goes back to the choice with what was chosen
  await confirm.getByTestId("settings-publish-cancel").click();
  await expect(form.getByTestId("settings-publish-name")).toHaveValue("careery-repo");
  await form.getByTestId("settings-publish-next").click();

  // while it runs the buttons are off (no second request)
  await mock(page, (m) => void (m.publishHold = true));
  await confirm.getByTestId("settings-publish-ok").click();
  await expect(confirm.getByTestId("settings-publish-running")).toBeVisible();
  await expect(confirm.getByTestId("settings-publish-ok")).toBeDisabled();
  await expect(confirm.getByTestId("settings-publish-cancel")).toBeDisabled();
  await confirm.getByTestId("settings-publish-ok").click({ force: true }).catch(() => null);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-running.png"), fullPage: true });
  await mock(page, (m) => void (m.publishHold = false));

  // done: the lines show the new repository, the action is gone, and what was done is said
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "gitea");
  await expect(gear.getByTestId("settings-repository-line")).toContainText("Gitea（alice@gitea.example.com）");
  await expect(gear.getByTestId("settings-repository-line")).toContainText("team/careery-repo");
  await expect(gear.getByTestId("settings-publish-done")).toHaveText("Gitea alice@gitea.example.com / team/careery-repo へ付け替えた");
  await expect(gear.getByTestId("settings-publish")).toHaveCount(0);
  expect(await mock(page, (m) => m.publishCalls)).toEqual([{ name: "careery", connection: "g1", owner: "team", repoName: "careery-repo", private: true }]);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-done.png"), fullPage: true });
});

test("付け替え: the center's refusal is shown as it is (also that the remote repository remains), and it can be tried again", async ({ page }) => {
  await seedMock(page, { repoConnections: [{ ...GITEA, owners: ["alice"] }], sessionRepositories: { careery: LOCAL } });
  const gear = await openGear(page, "careery");
  await gear.getByTestId("settings-publish-open").click();
  const form = gear.getByTestId("settings-publish-form");
  // one owner that is fine: chosen for the user
  await expect(form.getByTestId("settings-publish-target")).toContainText("Gitea alice@gitea.example.com / alice");
  await form.getByTestId("settings-publish-private").click();
  await form.getByTestId("settings-publish-next").click();
  await expect(gear.getByTestId("settings-publish-confirm")).toContainText("alice/careery（public）へ付け替えますか");

  const remains = "branch を送れなかった（接続が切れた）。alice/careery は作成済みで、残っている";
  await mock(page, (m, message) => void (m.publishError = { message, repoCode: "failed" }), remains);
  await gear.getByTestId("settings-publish-ok").click();
  await expect(gear.getByTestId("settings-publish-error")).toHaveText(remains);
  // back at the choice; the repository is still the local git
  await expect(form).toBeVisible();
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "local");
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-error.png"), fullPage: true });

  await mock(page, (m) => void (m.publishError = { message: "alice/careery は既に在る", repoCode: "exists" }));
  await form.getByTestId("settings-publish-next").click();
  await expect(gear.getByTestId("settings-publish-error")).toHaveCount(0); // the old reason is gone at the next try
  await gear.getByTestId("settings-publish-ok").click();
  await expect(gear.getByTestId("settings-publish-error")).toHaveText("alice/careery は既に在る");

  await mock(page, (m) => void (m.publishError = null));
  await form.getByTestId("settings-publish-next").click();
  await gear.getByTestId("settings-publish-ok").click();
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "gitea");
  expect((await mock(page, (m) => m.publishCalls)).at(-1)).toEqual({ name: "careery", connection: "g1", owner: "alice", repoName: "careery", private: false });
});

test("付け替え: not offered for a repository that is not a local git; without a usable connection the hint opens the connections", async ({ page }) => {
  await seedMock(page, { repoConnections: [STALE], sessionRepositories: { careery: LOCAL, "stroke-board": REMOTE } });
  const remote = await openGear(page, "stroke-board");
  await expect(remote.getByTestId("settings-repository")).toHaveAttribute("data-kind", "gitea");
  await expect(remote.getByTestId("settings-repository")).toContainText("ここでは変えられない");
  await expect(remote.getByTestId("settings-publish")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(remote).toBeHidden();
  // a session before the repositories: the folder field, and no 付け替え
  await page.locator("[data-testid=session-settings-open][data-name=agent-messenger]").click();
  await expect(page.getByTestId("settings-dialog").getByTestId("settings-path")).toBeVisible();
  await expect(page.getByTestId("settings-dialog").getByTestId("settings-publish")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // a local git, and the only connection needs a new login: the hint, and the way to the connections
  await page.locator("[data-testid=session-settings-open][data-name=careery]").click();
  const gear = page.getByTestId("settings-dialog");
  await gear.getByTestId("settings-publish-open").click();
  const none = gear.getByTestId("settings-publish-none");
  await expect(none).toContainText("使える GitHub・Gitea の接続が無い");
  await expect(gear.getByTestId("settings-publish-form")).toHaveCount(0);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-publish-no-connection.png"), fullPage: true });
  await none.getByTestId("settings-publish-open-connections").click();
  const conns = page.getByTestId("repo-connections-dialog");
  await expect(conns.getByTestId("repo-connection-h2")).toBeVisible();
  // a Gitea is connected from there: the choice is there at once
  await conns.getByTestId("repo-add-gitea").click();
  const gitea = page.getByTestId("repo-gitea-form");
  await gitea.getByTestId("repo-gitea-url").fill("https://gitea.example.com");
  await gitea.getByTestId("repo-gitea-username").fill("alice");
  await gitea.getByTestId("repo-gitea-password").fill("pw-e2e");
  await gitea.getByTestId("repo-gitea-submit").click();
  await conns.getByTestId("repo-connections-close").click();
  await expect(gear.getByTestId("settings-publish-none")).toHaveCount(0);
  await expect(gear.getByTestId("settings-publish-target")).toContainText("Gitea alice@gitea.example.com / alice");
});

test("the move to the new layout: prepared is a plain note, blocked a warning with the center's reason and a mark in the list", async ({ page }) => {
  const reason = "repo という名前が既に在り、版 1 の形でない";
  await seedMock(page, { repoConnections: [], repoMigrations: { careery: { state: "prepared", reason: null }, "stroke-board": { state: "blocked", reason } } });
  const gear = await openGear(page, "careery");
  // the list marks only the blocked one (the reason is its title)
  await expect(sideRow(page, "stroke-board").getByTestId("side-migration-blocked")).toHaveAttribute("title", `新しい配置へ移せていない: ${reason}`);
  await expect(sideRow(page, "careery").getByTestId("side-migration-blocked")).toHaveCount(0);
  await expect(sideRow(page, "agent-messenger").getByTestId("side-migration-blocked")).toHaveCount(0);

  await expect(gear.getByTestId("settings-migration")).toHaveAttribute("data-state", "prepared");
  await expect(gear.getByTestId("settings-migration")).toContainText("次に手が空いた時のリセッションで新しい配置（repo/ 起点）へ移る");
  await expect(gear.getByTestId("settings-path")).toBeVisible(); // not moved yet: the folder field as before
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-migration-prepared.png"), fullPage: true, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(gear).toBeHidden();

  await page.locator("[data-testid=session-settings-open][data-name=stroke-board]").click();
  await expect(gear.getByTestId("settings-migration")).toHaveAttribute("data-state", "blocked");
  await expect(gear.getByTestId("settings-migration")).toContainText(`新しい配置（repo/ 起点）へ移せていない: ${reason}`);
  await page.screenshot({ path: resolve(SHOT_DIR, "repo-migration-blocked.png"), fullPage: true, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(gear).toBeHidden();

  // a session with no migration says nothing
  await page.locator("[data-testid=session-settings-open][data-name=agent-messenger]").click();
  await expect(gear.getByTestId("settings-path")).toBeVisible();
  await expect(gear.getByTestId("settings-migration")).toHaveCount(0);
});

test("a center without the migration field: the list and the settings are as they were (the read is rejected once, nothing breaks)", async ({ page }) => {
  await seedMock(page, { repoConnections: [], sessionRepositories: { careery: LOCAL } });
  const gear = await openGear(page, "careery");
  await expect(page.getByTestId("side-migration-blocked")).toHaveCount(0);
  await expect(gear.getByTestId("settings-migration")).toHaveCount(0);
  // the repository (another request) is still shown
  await expect(gear.getByTestId("settings-repository")).toHaveAttribute("data-kind", "local");
});
