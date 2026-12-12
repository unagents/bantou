import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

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
    instruction: write it
    requires: [proposal]
apply:
  requires: [design]
  tracks: tasks.md
`;

async function openCenterTab(page: Page, tab: string) {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: tab, exact: true }).click();
}

const updates = (mutations: { name: string; variables: Record<string, unknown> }[]) => mutations.filter((m) => m.name === "updateCenterSettings");

/** The center view's 共通の設定 and OpenSpec read the center-wide settings on the web too, and save a change to the center. */
export function centerSettingsTests() {
  test("共通の設定: the loaded values show, a change is saved to the center", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setCenterSettings({ workerArgs: "--model opus", openspecUrl: "https://openspec.example.test/mcp" });
    await openCenterTab(page, "共通の設定");
    const args = page.getByTestId("center-worker-args");
    await expect(args).toHaveValue("--model opus");
    await expect(args).toBeEnabled();
    await args.fill("--model sonnet");
    await page.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = updates(stack.mutations);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.variables.settings as Record<string, unknown>).workerArgs).toBe("--model sonnet");
  });

  test("OpenSpec: the schemas are listed, one opened, a step edited and saved to the center", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setCenterSettings({ guardrailSchemas: { flow: { schema: SCHEMA, templates: { "proposal.md": "# P" } }, other: { schema: "name: other\n", templates: {} } } });
    await openCenterTab(page, "OpenSpec");
    await expect(page.getByTestId("center-guardrail-open")).toHaveText(["flow", "other"]);
    await page.getByTestId("center-guardrail-open").first().click();
    await expect(page.getByTestId("center-guardrail-step")).toHaveCount(2);
    const desc = page.getByTestId("center-guardrail-step-description").nth(1);
    await desc.fill("how, in detail");
    await desc.blur();
    await page.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = updates(stack.mutations);
    expect(sent).toHaveLength(1);
    const schemas = (sent[0]!.variables.settings as { guardrailSchemas: Record<string, { schema: string; templates: Record<string, string> }> }).guardrailSchemas;
    expect(Object.keys(schemas)).toEqual(["flow"]);
    expect(schemas.flow!.schema).toContain("description: how, in detail");
    expect(schemas.flow!.templates).toEqual({ "proposal.md": "# P" });
  });
}
