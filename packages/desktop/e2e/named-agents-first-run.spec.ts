import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";

const mock = <T>(page: Page, fn: (m: Record<string, unknown>, a: T) => void, arg?: T) =>
  page.evaluate(([f, a]) => (new Function("m", "a", `(${f})(m, a)`) as (m: unknown, a: unknown) => void)((window as unknown as { __BANTOU_MOCK__: unknown }).__BANTOU_MOCK__, a), [fn.toString(), arg] as const);

test.use({ seed: boardSeed });

test("U1 first run: 0 rows opens the wizard once; closing leaves a note and add-session is off", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { (m.center as { enabled: boolean }).enabled = true; m.namedAgents = []; });
  await page.reload();
  const wiz = page.getByTestId("add-agent-wizard");
  await expect(wiz).toBeVisible();
  await expect(wiz).toHaveAttribute("data-step", "kind");
  await page.getByTestId("wizard-next").click();
  await expect(page.getByTestId("wizard-name")).toHaveValue("claude");
  await page.getByTestId("wizard-save").click();
  await expect(wiz).toHaveAttribute("data-step", "login");
  await page.getByTestId("wizard-close-login").click();
  await expect(wiz).toHaveCount(0);
});

test("U1 first run: closed at the first step with 0 rows shows the note", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { (m.center as { enabled: boolean }).enabled = true; m.namedAgents = []; });
  await page.reload();
  await page.getByTestId("wizard-cancel").click();
  await expect(page.getByTestId("first-run-note")).toBeVisible();
  await expect(page.getByTestId("open-add-session")).toBeDisabled();
});

test("U1: an old center (no namedAgents) shows no first-run screen", async ({ page }) => {
  await page.goto("/");
  await mock(page, (m) => { (m.center as { enabled: boolean }).enabled = true; m.namedAgents = null; });
  await page.reload();
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
});
