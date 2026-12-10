import { resolve } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { SHOT_DIR } from "./paths";
import { boardSeed } from "./seed";

// The center view's OpenSpec tab: the schema definitions are edited step by step (GuardrailSchemaEditor); only the dialog's save sends them.
type Mock = {
  centerCommonSettings: Record<string, unknown>;
  calls: { cmd: string; args?: Record<string, unknown> }[];
};
const mock = <T>(page: Page, fn: (m: Mock) => T) =>
  page.evaluate(
    (src) => new Function("m", `return (${src})(m)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__),
    fn.toString(),
  ) as Promise<T>;
const updates = (page: Page) =>
  mock(page, (m) => m.calls.filter((c) => c.cmd === "center_call" && (c.args as { name?: string }).name === "center_settings_update"));

const SCHEMA = `name: flow
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: why
    template: proposal.md
    instruction: write it
    requires: []
  - id: design
    generates: design.md
    description: how
    template: design.md
    instruction: draw it
    requires:
      - proposal
apply:
  requires:
    - design
  tracks: tasks.md
  instruction: do it
`;

const stepIds = (dlg: ReturnType<Page["getByTestId"]>) =>
  dlg.getByTestId("center-guardrail-step-id").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

async function openOpenSpec(page: Page, settings: Record<string, unknown>) {
  await page.goto("/");
  await mock(page, (m) => {
    m.centerCommonSettings = {};
  });
  await page.evaluate((s) => {
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerCommonSettings = s;
  }, settings);
  await page.getByTestId("open-center").click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg).toHaveAttribute("data-view", "center");
  await dlg.getByRole("tab", { name: "OpenSpec", exact: true }).click();
  await expect(dlg.getByTestId("center-openspec-section")).toBeVisible();
  return dlg;
}

test.use({ seed: boardSeed });

test.describe("OpenSpec tab: schema steps editor", () => {
  test("list → open → edit steps; saved once, only by the dialog's save", async ({ page }) => {
    const dlg = await openOpenSpec(page, {
      guardrailSchemas: { flow: { schema: SCHEMA, templates: { "proposal.md": "# P" } }, other: { schema: "name: other\n", templates: {} } },
    });
    const rows = dlg.getByTestId("center-guardrail-row");
    await expect(rows).toHaveCount(2);
    await expect(dlg.getByTestId("center-guardrail-open")).toHaveText(["flow", "other"]);
    await expect(dlg.getByTestId("center-guardrail-editor")).toHaveCount(0);

    await dlg.getByTestId("center-guardrail-open").first().click();
    const steps = dlg.getByTestId("center-guardrail-step");
    await expect(steps).toHaveCount(2);
    await expect.poll(() => stepIds(dlg)).toEqual(["proposal", "design"]);
    await expect(dlg.getByTestId("center-guardrail-apply-tracks")).toHaveValue("tasks.md");
    // apply has no remove button
    await expect(dlg.getByTestId("center-guardrail-apply").getByTestId("center-guardrail-step-remove")).toHaveCount(0);
    await expect(dlg.getByTestId("center-tab-dirty-openspec")).toHaveCount(0);

    // edit a field
    const id1 = dlg.getByTestId("center-guardrail-step-description").nth(1);
    await id1.fill("how, in detail");
    await id1.blur();
    await expect(dlg.getByTestId("center-tab-dirty-openspec")).toHaveText("未保存");
    // add a step
    await dlg.getByTestId("center-guardrail-step-add").click();
    await expect(steps).toHaveCount(3);
    const newId = dlg.getByTestId("center-guardrail-step-id").nth(2);
    await newId.fill("tasks");
    await newId.blur();
    await expect.poll(() => stepIds(dlg)).toEqual(["proposal", "design", "tasks"]);
    // move it up
    await dlg.getByTestId("center-guardrail-step-up").nth(2).click();
    await expect.poll(() => stepIds(dlg)).toEqual(["proposal", "tasks", "design"]);
    await dlg.getByTestId("center-guardrail-step-down").nth(0).click();
    await expect.poll(() => stepIds(dlg)).toEqual(["tasks", "proposal", "design"]);
    // remove it
    await dlg.getByTestId("center-guardrail-step-remove").nth(0).click();
    await expect.poll(() => stepIds(dlg)).toEqual(["proposal", "design"]);

    // the YAML view holds the same content
    await dlg.getByTestId("center-guardrail-mode").click();
    const text = dlg.getByTestId("center-guardrail-text");
    await expect(text).toBeVisible();
    const yaml = await text.inputValue();
    expect(yaml).toContain("description: how, in detail");
    expect(yaml).not.toContain("id: tasks");
    expect(yaml.indexOf("id: proposal")).toBeLessThan(yaml.indexOf("id: design"));
    expect(yaml).toContain("tracks: tasks.md");
    // back to steps
    await dlg.getByTestId("center-guardrail-mode").click();
    await expect(steps).toHaveCount(2);

    // nothing went to the center while editing
    expect(await updates(page)).toHaveLength(0);
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = await updates(page);
    expect(sent).toHaveLength(1);
    const body = (sent[0].args as { arguments: { settings: { guardrailSchemas: Record<string, { schema: string; templates: Record<string, string> }> } } })
      .arguments.settings;
    expect(Object.keys(body.guardrailSchemas)).toEqual(["flow"]);
    expect(body.guardrailSchemas.flow.schema).toBe(yaml);
    expect(body.guardrailSchemas.flow.templates).toEqual({ "proposal.md": "# P" });
  });

  for (const width of [1280, 480]) {
    test(`shots at ${width}px: list, opened schema, steps`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const dlg = await openOpenSpec(page, {
        guardrailSchemas: { flow: { schema: SCHEMA, templates: { "proposal.md": "# P" } }, other: { schema: "name: other\n", templates: {} } },
      });
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-list-${width}.png`) });
      await dlg.getByTestId("center-guardrail-open").first().click();
      await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(2);
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-open-${width}.png`) });
      await dlg.getByTestId("center-guardrail-apply").scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-steps-${width}.png`) });
    });
  }

  test("unreadable YAML opens as text; steps view is not offered", async ({ page }) => {
    const dlg = await openOpenSpec(page, { guardrailSchemas: { broken: { schema: "artifacts: [\n  - id: a\n", templates: {} } } });
    await dlg.getByTestId("center-guardrail-open").click();
    await expect(dlg.getByTestId("center-guardrail-yaml-error")).toBeVisible();
    await expect(dlg.getByTestId("center-guardrail-text")).toHaveValue("artifacts: [\n  - id: a\n");
    await expect(dlg.getByTestId("center-guardrail-mode")).toBeDisabled();
    await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(0);
  });
});
