import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

type M = {
  centerUpdate: Record<string, unknown>;
  centerUpdateUnsupported: boolean;
  centerUpdateCheckResult: Record<string, unknown>;
  centerUpdateStartRefusal: string | null;
  centerUpdateStartResult: Record<string, unknown>;
  centerUpdateCalls: string[];
  centerReachable: boolean;
  center: { enabled: boolean };
};

const mock = <T>(page: Page, fn: (m: M, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __BANTOU_MOCK__: M }).__BANTOU_MOCK__.centerUpdateCalls);

const available = { state: "available", latestVersion: "0.1.79", checkedAt: "2026-12-01T00:00:00.000Z" };

async function open(page: Page, patch: Record<string, unknown> = {}) {
  await page.goto("/");
  await mock(page, (m, p) => { m.center.enabled = true; Object.assign(m.centerUpdate, p); }, patch);
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-update")).toBeVisible();
}

test("before a check: host, version, 未確認; opening does not call check", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("center-update-host")).toHaveText("mock-host");
  await expect(page.getByTestId("center-update-current")).toContainText("0.1.78");
  await expect(page.getByTestId("center-update-latest")).toContainText("未確認");
  await expect(page.getByTestId("center-update-start")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await calls(page)).toEqual(["CenterUpdate"]);
});

test("check → latest (no update button)", async ({ page }) => {
  await open(page);
  await mock(page, (m) => { m.centerUpdateCheckResult = { latestVersion: "0.1.78", checkedAt: "2026-12-01T00:00:00.000Z", state: "idle" }; });
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-latest")).toContainText("0.1.78");
  await expect(page.getByTestId("center-update-latest")).not.toContainText("未確認");
  await expect(page.getByTestId("center-update-start")).toHaveCount(0);
  expect(await calls(page)).toContain("CheckCenterUpdate");
});

test("check → a new version: the update button names it", async ({ page }) => {
  await open(page);
  await mock(page, (m, p) => { m.centerUpdateCheckResult = p; }, available);
  await page.getByTestId("center-update-check").click();
  await expect(page.getByTestId("center-update-start")).toHaveText("0.1.79 に更新");
  await expect(page.getByTestId("center-update-start")).toBeEnabled();
});

test("confirm without working sessions: no checkbox, 更新する is enabled, cancel closes", async ({ page }) => {
  await open(page, available);
  await page.getByTestId("center-update-start").click();
  await expect(page.getByTestId("center-update-confirm-host")).toHaveText("mock-host");
  await expect(page.getByTestId("center-update-confirm-versions")).toHaveText("0.1.78 → 0.1.79");
  await expect(page.getByTestId("center-update-confirm")).toContainText("全 session が止まって戻ります（約 40 秒）");
  await expect(page.getByTestId("center-update-ack")).toHaveCount(0);
  await expect(page.getByTestId("center-update-go")).toBeEnabled();
  await page.getByTestId("center-update-cancel").click();
  await expect(page.getByTestId("center-update-confirm")).toHaveCount(0);
});

test("confirm with working sessions: re-read on open, needs the checkbox", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerUpdate.workingSessions = [{ name: "alpha", state: "working" }, { name: "beta", state: "needs_input" }, { name: "gamma", state: "unknown" }, { name: "delta", state: "remote" }]; });
  await page.getByTestId("center-update-start").click();
  const rows = page.getByTestId("center-update-working-row");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveText("alpha: 作業中");
  await expect(rows.nth(1)).toHaveText("beta: 入力待ち");
  await expect(rows.nth(2)).toHaveText("gamma: 状態不明");
  await expect(rows.nth(3)).toHaveText("delta: remote の指示が未完了");
  await expect(page.getByTestId("center-update-go")).toBeDisabled();
  await page.getByTestId("center-update-ack").click();
  await expect(page.getByTestId("center-update-go")).toBeEnabled();
});

test("a refusal shows its reason and stays in the confirm", async ({ page }) => {
  await open(page, available);
  await mock(page, (m) => { m.centerUpdateStartRefusal = "別の更新が進んでいる"; });
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-go").click();
  await expect(page.getByTestId("center-update-refused")).toContainText("別の更新が進んでいる");
  await expect(page.getByTestId("center-update-confirm")).toBeVisible();
});

test("updating: the step in Japanese; the connection drops and comes back with the result; reopen keeps going", async ({ page }) => {
  await open(page, available);
  await page.getByTestId("center-update-start").click();
  await page.getByTestId("center-update-go").click();
  expect(await calls(page)).toContain("StartCenterUpdate:0.1.79");
  await expect(page.getByTestId("center-update-step")).toHaveText("取得中");
  await mock(page, (m) => { m.centerUpdate.step = "stopping"; });
  await expect(page.getByTestId("center-update-step")).toHaveText("center を停止中", { timeout: 6000 });

  // the center goes down: not an error
  await mock(page, (m) => { m.centerReachable = false; });
  await expect(page.getByTestId("center-update-waiting")).toHaveText("center の再起動を待っています", { timeout: 8000 });
  await expect(page.getByTestId("center-update-error")).toHaveCount(0);
  await expect(page.getByTestId("center-update-waited-long")).toHaveCount(0);

  // closing and opening the dialog while it is down still shows the wait
  await page.keyboard.press("Escape");
  await mock(page, (m) => { m.centerReachable = true; m.centerUpdate.step = "verifying"; });
  await page.getByTestId("open-center").click();
  await expect(page.getByTestId("center-update-step")).toHaveText("確認中");

  await mock(page, (m) => { Object.assign(m.centerUpdate, { state: "succeeded", step: "succeeded", currentVersion: "0.1.79" }); });
  await expect(page.getByTestId("center-update-outcome")).toContainText("0.1.79 に更新しました", { timeout: 6000 });
});

test("the wait over 3 minutes adds the pointer to the host's menu bar and keeps waiting", async ({ page }) => {
  await page.clock.install();
  await open(page, { state: "updating", step: "stopping" });
  await mock(page, (m) => { m.centerReachable = false; });
  await page.clock.fastForward(3000);
  await expect(page.getByTestId("center-update-waiting")).toBeVisible();
  await expect(page.getByTestId("center-update-waited-long")).toHaveCount(0);
  await page.clock.fastForward(181_000);
  await expect(page.getByTestId("center-update-waited-long")).toContainText("center の host の menu bar で結果を確かめてください");
  await expect(page.getByTestId("center-update-waiting")).toBeVisible();
});

for (const [step, kind, text] of [
  ["failed", "failed", "動いたまま"],
  ["rolled_back", "rolled_back", "前の版に戻りました"],
  ["rollback_failed", "rollback_failed", "戻せませんでした"],
] as const) {
  test(`failure result: ${step}`, async ({ page }) => {
    await open(page, { state: "failed", step, message: "検査で落ちた" });
    await expect(page.getByTestId("center-update-outcome")).toHaveAttribute("data-outcome", kind);
    await expect(page.getByTestId("center-update-outcome")).toContainText(text);
    await expect(page.getByTestId("center-update-reason")).toHaveText("検査で落ちた");
  });
}

test("canUpdate=false: buttons disabled and the reason shown", async ({ page }) => {
  await open(page, { ...available, canUpdate: false, canUpdateReason: "launchd の管理下に無い" });
  await expect(page.getByTestId("center-update-cannot")).toHaveText("launchd の管理下に無い");
  await expect(page.getByTestId("center-update-check")).toBeDisabled();
  await expect(page.getByTestId("center-update-start")).toBeDisabled();
});

test.describe("an older center", () => {
  test.use({ seed: boardSeed });
  test("says it cannot update from here; sessions and the dialog keep working", async ({ page }) => {
    await page.goto("/");
    await mock(page, (m) => { m.center.enabled = true; m.centerUpdateUnsupported = true; });
    await expect(page.locator('[data-testid=side-row]').first()).toBeVisible();
    await page.getByTestId("open-center").click();
    await expect(page.getByTestId("center-update-unsupported")).toHaveText("この版の center は画面から更新できません");
    await expect(page.getByTestId("center-update-check")).toHaveCount(0);
    await expect(page.getByTestId("center-rc")).toHaveCount(2);
    await expect(page.getByTestId("center-server-row")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid=side-row]').first()).toBeVisible();
  });
});
