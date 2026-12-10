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

/** The tabs' selected mark (UTabs' indicator) has the same box twice in a row, and it lies under the selected tab. */
async function waitIndicatorStill(dlg: ReturnType<Page["getByTestId"]>) {
  const indicator = dlg.getByTestId("center-tabs").locator('[data-slot="indicator"]');
  const selected = dlg.getByRole("tab", { selected: true });
  let last = "";
  await expect
    .poll(async () => {
      const [i, t] = await Promise.all([indicator.boundingBox(), selected.boundingBox()]);
      const now = JSON.stringify(i);
      const still = now === last && !!i && !!t && Math.abs(i.x - t.x) < 2 && Math.abs(i.width - t.width) < 2;
      last = now;
      return still;
    }, { intervals: [100] })
    .toBe(true);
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
      // the selected tab's mark slides into place: wait until the tab is selected and the mark stops moving
      await expect(dlg.getByRole("tab", { name: "OpenSpec", exact: true })).toHaveAttribute("aria-selected", "true");
      await waitIndicatorStill(dlg);
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-list-${width}.png`) });
      await dlg.getByTestId("center-guardrail-open").first().click();
      await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(2);
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-open-${width}.png`) });
      await dlg.getByTestId("center-guardrail-apply").scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(SHOT_DIR, `openspec-steps-${width}.png`) });
    });
  }

  test("a save that stops half way keeps the same schema open (by name, not by its place in the list)", async ({ page }) => {
    const dlg = await openOpenSpec(page, {
      guardrailSchemas: { flow: { schema: SCHEMA, templates: {} }, other: { schema: "name: other\n", templates: {} } },
    });
    await dlg.getByTestId("center-guardrail-open").nth(1).click();
    await dlg.getByTestId("center-guardrail-mode").click();
    await dlg.getByTestId("center-guardrail-text").fill("name: other\nversion: 2\n");
    // this PC's center fails to save after the common settings were saved: the dialog stays, its rows read again
    await dlg.getByRole("tab", { name: "この PC の center", exact: true }).click();
    await dlg.getByTestId("center-port").fill("7920");
    await mock(page, (m) => {
      (m as unknown as { centerSetSettingsError: string }).centerSetSettingsError = "書けない";
    });
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("settings-error")).toContainText("共通の設定は保存済み");
    expect(await updates(page)).toHaveLength(1);
    // the mock keeps only the sent schemas: "other" is the first row now, and it is still the open one
    await dlg.getByRole("tab", { name: "OpenSpec", exact: true }).click();
    await expect(dlg.getByTestId("center-guardrail-open")).toHaveText(["other"]);
    await expect(dlg.getByTestId("center-guardrail-editor")).toBeVisible();
    await expect(dlg.getByTestId("center-guardrail-editor")).toContainText("other");
    await expect(dlg.getByTestId("center-guardrail-text")).toHaveValue("name: other\nversion: 2\n");
  });

  test("center off: a wrong saved port and token of this PC's center (no fields to fix) do not hold the common and OpenSpec save", async ({ page }) => {
    const dlg = await openOpenSpec(page, { guardrailSchemas: { flow: { schema: SCHEMA, templates: {} } } });
    await page.evaluate(() => {
      const m = (window as unknown as { __BANTOU_MOCK__: { center: { enabled: boolean; port: number; token: string } } }).__BANTOU_MOCK__;
      Object.assign(m.center, { enabled: false, port: 70000, token: "short" });
    });
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    await page.getByTestId("open-center").click();
    await expect(dlg).toHaveAttribute("data-view", "center");
    await expect(dlg.getByRole("tab", { name: "この PC の center", exact: true })).toHaveCount(0);
    // common
    await dlg.getByRole("tab", { name: "共通の設定", exact: true }).click();
    await expect(dlg.getByTestId("center-common-instructions")).toBeEnabled();
    await dlg.getByTestId("center-common-instructions").fill("共通の指示");
    // OpenSpec
    await dlg.getByRole("tab", { name: "OpenSpec", exact: true }).click();
    await dlg.getByTestId("center-guardrail-open").first().click();
    const d = dlg.getByTestId("center-guardrail-step-description").nth(1);
    await d.fill("how, off");
    await d.blur();
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    await expect(dlg).toBeHidden();
    const sent = await updates(page);
    expect(sent).toHaveLength(1);
    const body = (sent[0].args as { arguments: { settings: { guardrailSchemas: Record<string, { schema: string }> } & Record<string, unknown> } })
      .arguments.settings;
    expect(JSON.stringify(body)).toContain("共通の指示");
    expect(body.guardrailSchemas.flow.schema).toContain("how, off");
  });

  test("unreadable YAML opens as text; steps view is not offered", async ({ page }) => {
    const dlg = await openOpenSpec(page, { guardrailSchemas: { broken: { schema: "artifacts: [\n  - id: a\n", templates: {} } } });
    await dlg.getByTestId("center-guardrail-open").click();
    await expect(dlg.getByTestId("center-guardrail-yaml-error")).toBeVisible();
    await expect(dlg.getByTestId("center-guardrail-text")).toHaveValue("artifacts: [\n  - id: a\n");
    await expect(dlg.getByTestId("center-guardrail-mode")).toBeDisabled();
    await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(0);
  });
});
