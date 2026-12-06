import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";

const SCHEMA = `# keep this comment
name: custom
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    instruction: First draft
    requires: []
    extension:
      keep: true
  - id: design
    generates: design.md
    requires: [proposal]
apply:
  requires: [design]
  instruction: Keep this too
`;

async function openSettings(page: import("@playwright/test").Page) {
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
}

async function seed(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.evaluate((schema) => {
    const m = (window as unknown as { __BANTOU_MOCK__: { centerCommonSettings: Record<string, unknown> } }).__BANTOU_MOCK__;
    m.centerCommonSettings = {
      instructions: "共通の指示",
      guardrailSchemas: {
        custom: { schema, templates: { "proposal.md": "# Proposal\n" } },
        second: { schema: "name: second\nartifacts: []\n", templates: {} },
      },
    };
  }, SCHEMA);
  await openSettings(page);
}

test("settings tabs separate center, common settings and OpenSpec without changing loaded YAML", async ({ page }) => {
  await seed(page);
  await expect(page.getByTestId("settings-tab-center")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("center-common-section")).toBeHidden();
  await expect(page.getByTestId("center-openspec-section")).toBeHidden();
  await page.getByTestId("settings-tab-common").click();
  await expect(page.getByTestId("center-common-instructions")).toHaveValue("共通の指示");
  await expect(page.getByTestId("center-openspec-section")).toBeHidden();
  await page.getByTestId("settings-tab-openspec").click();
  await expect(page.getByTestId("center-common-section")).toBeHidden();
  await expect(page.getByTestId("center-guardrail-text").first()).toHaveValue(SCHEMA);
  await expect(page.getByTestId("center-guardrail-0-step-text")).toHaveCount(2);
  await expect(page.getByTestId("center-guardrail-name").first()).toBeDisabled();
  await page.getByTestId("center-guardrail-select").nth(1).click();
  await expect(page.getByTestId("center-guardrail-row").first()).toBeHidden();
  await expect(page.getByTestId("center-guardrail-row").nth(1)).toBeVisible();
  await page.getByTestId("center-guardrail-select").first().click();
  await expect(page.getByTestId("center-guardrail-text").first()).toHaveValue(SCHEMA);
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: resolve(SHOT_DIR, "settings-openspec.png") });
});

test("step editing, ordering and templates survive save and reopening", async ({ page }) => {
  await seed(page);
  await page.getByTestId("settings-tab-openspec").click();
  const steps = page.getByTestId("center-guardrail-0-step-text");
  await steps.first().fill("id: proposal\ngenerates: changed.md\ninstruction: Revised\nrequires: []\nextension:\n  keep: true\n");
  await page.getByTestId("center-guardrail-0-step-down").first().click();
  await expect(steps.first()).toHaveValue(/id: design/);
  await page.getByTestId("center-guardrail-0-step-add").click();
  await expect(steps).toHaveCount(3);
  await page.getByTestId("center-guardrail-0-step-remove").last().click();
  await expect(steps).toHaveCount(2);
  await page.getByTestId("center-guardrail-template-body").first().fill("# Revised proposal\n");
  const edited = await page.getByTestId("center-guardrail-text").first().inputValue();
  expect(edited).toContain("# keep this comment");
  expect(edited).toContain("instruction: Keep this too");
  expect(edited).toContain("keep: true");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-dialog")).toBeHidden();
  await openSettings(page);
  await page.getByTestId("settings-tab-openspec").click();
  await expect(page.getByTestId("center-guardrail-text").first()).toHaveValue(edited);
  await expect(page.getByTestId("center-guardrail-template-body").first()).toHaveValue("# Revised proposal\n");
  await expect(page.getByTestId("center-guardrail-select")).toHaveCount(2);
});

test("unfinished step YAML blocks save across tabs; raw YAML repairs it", async ({ page }) => {
  await seed(page);
  await page.getByTestId("settings-tab-openspec").click();
  await page.getByTestId("center-guardrail-0-step-text").first().fill("id: [");
  await expect(page.getByTestId("center-guardrail-0-step-error")).toBeVisible();
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("settings-tab-common").click();
  await page.getByTestId("center-common-instructions").fill("変更した共通指示");
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("settings-tab-openspec").click();
  await expect(page.getByTestId("center-guardrail-0-step-text").first()).toHaveValue("id: [");
  await page.getByTestId("center-guardrail-text").first().fill(SCHEMA + "# repaired\n");
  await expect(page.getByTestId("center-guardrail-0-step-error")).toHaveCount(0);
  await expect(page.getByTestId("settings-save")).toBeEnabled();
});
