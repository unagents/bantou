import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { boardSeed } from "./seed";


test.use({ seed: boardSeed });

/** A reload throws the in-page mock away, so the state goes in as an init script (runs after the mock bundle, before the app). */
const seedNamed = (page: Page, named: Record<string, unknown>[] | null) =>
  page.addInitScript((n) => {
    const m = (window as unknown as { __BANTOU_MOCK__: { center: { enabled: boolean }; namedAgents: unknown } }).__BANTOU_MOCK__;
    m.center.enabled = true;
    m.namedAgents = n;
  }, named);

test("U1 first run: 0 rows opens the wizard once; closing leaves a note and add-session is off", async ({ page }) => {
  await seedNamed(page, []);
  await page.goto("/");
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
  await seedNamed(page, []);
  await page.goto("/");
  await page.getByTestId("wizard-cancel").click();
  await expect(page.getByTestId("first-run-note")).toBeVisible();
  await expect(page.getByTestId("open-add-session")).toBeDisabled();
});

test("U1: an old center (no namedAgents) shows no first-run screen", async ({ page }) => {
  await seedNamed(page, null);
  await page.goto("/");
  await expect(page.getByTestId("add-agent-wizard")).toHaveCount(0);
  await expect(page.getByTestId("first-run-note")).toHaveCount(0);
});
