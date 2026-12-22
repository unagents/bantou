import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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

// The schema file of the shared UI's fixture (OpenSpec's spec-driven): what a user would pick from the disk (#108).
const FIXTURE_BYTES = readFileSync(fileURLToPath(new URL("../../ui/test/fixtures/openspec-spec-driven/schema.yaml", import.meta.url)));
const FIXTURE = FIXTURE_BYTES.toString("utf8");
const yamlFile = (name: string, body: string | Buffer) => ({ name, mimeType: "application/yaml", buffer: typeof body === "string" ? Buffer.from(body, "utf8") : body });

async function openCenterTab(page: Page, tab: string) {
  await page.goto("/");
  await page.getByTestId("open-center").click();
  await page.getByTestId("center-tabs").getByRole("tab", { name: tab, exact: true }).click();
}

const updates = (mutations: { name: string; variables: Record<string, unknown> }[]) => mutations.filter((m) => m.name === "updateCenterSettings");
type Schemas = Record<string, { schema: string; templates: Record<string, string> }>;
const schemasOf = (m: { variables: Record<string, unknown> }) => (m.variables.settings as { guardrailSchemas: Schemas }).guardrailSchemas;

/** The YAML view of the open schema (switched to when the steps are shown). */
async function yamlText(page: Page) {
  const text = page.getByTestId("center-guardrail-text");
  if (!(await text.isVisible())) await page.getByTestId("center-guardrail-mode").click();
  await expect(text).toBeVisible();
  return text;
}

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
    const schemas = schemasOf(sent[0]!);
    expect(Object.keys(schemas)).toEqual(["flow"]);
    expect(schemas.flow!.schema).toContain("description: how, in detail");
    expect(schemas.flow!.templates).toEqual({ "proposal.md": "# P" });
  });

  for (const name of ["schema.yaml", "schema.yml"]) {
    test(`OpenSpec: a schema added from ${name} is opened as it was read, saved once as a new name beside the saved ones, and shown again after a reload`, async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      stack.setCenterSettings({
        openspecUrl: "https://openspec.example.test/mcp",
        guardrailSchemas: { flow: { schema: SCHEMA, templates: { "proposal.md": "# P" } }, other: { schema: "name: other\n", templates: {} } },
      });
      await openCenterTab(page, "OpenSpec");
      const names = page.getByTestId("center-guardrail-open");
      await expect(names).toHaveText(["flow", "other"]);
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("center-guardrail-import").click()]);
      expect(chooser.isMultiple()).toBe(false);
      await chooser.setFiles(yamlFile(name, FIXTURE_BYTES));
      await expect(names).toHaveText(["flow", "other", "spec-driven"]);
      await expect(page.getByTestId("center-guardrail-import-error")).toHaveCount(0);
      await expect(page.getByTestId("center-guardrail-editor")).toContainText("spec-driven");
      await expect(page.getByTestId("center-guardrail-step")).toHaveCount(4);
      await expect(page.getByTestId("center-guardrail-apply-tracks")).toHaveValue("tasks.md");
      await expect(page.getByTestId("center-guardrail-template-note")).toContainText("テンプレートは別途登録してください");
      await expect(await yamlText(page)).toHaveValue(FIXTURE);
      expect(updates(stack.mutations)).toHaveLength(0);

      await page.getByTestId("settings-save").click();
      await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
      const sent = updates(stack.mutations);
      expect(sent).toHaveLength(1);
      expect(schemasOf(sent[0]!)).toEqual({ "spec-driven": { schema: FIXTURE, templates: {} } });

      // read again from the center (which merges by name): the saved ones are still there, the new one has the same text
      await openCenterTab(page, "OpenSpec");
      await expect(names).toHaveText(["flow", "other", "spec-driven"]);
      await names.nth(2).click();
      await expect(page.getByTestId("center-guardrail-step")).toHaveCount(4);
      await expect(await yamlText(page)).toHaveValue(FIXTURE);
      await names.nth(0).click();
      await expect(page.getByTestId("center-guardrail-template-path")).toHaveValue("proposal.md");
      expect(updates(stack.mutations)).toHaveLength(1);
    });
  }

  test("OpenSpec: a file that is refused (same name, broken, no name) or a cancelled dialog changes nothing and sends nothing", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    stack.setCenterSettings({ guardrailSchemas: { flow: { schema: SCHEMA, templates: {} } } });
    await openCenterTab(page, "OpenSpec");
    const names = page.getByTestId("center-guardrail-open");
    const input = page.getByTestId("center-guardrail-import-file");
    const error = page.getByTestId("center-guardrail-import-error");
    await expect(names).toHaveText(["flow"]);
    for (const [body, why] of [
      ["name: flow\n", /重なっている: flow/],
      ["name: a\nartifacts: [\n", /YAML が読めない/],
      ["version: 1\n", /name が無い/],
      ["", /ファイルが空/],
    ] as [string, RegExp][]) {
      await input.setInputFiles(yamlFile("schema.yml", body));
      await expect(error).toContainText(why);
      await expect(names).toHaveText(["flow"]);
      await expect(page.getByTestId("center-guardrail-editor")).toHaveCount(0);
    }
    await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("center-guardrail-import").click()]);
    await input.setInputFiles([]);
    await expect(names).toHaveText(["flow"]);
    // after the failures a good file is added
    await input.setInputFiles(yamlFile("schema.yml", "name: ok1\n"));
    await expect(names).toHaveText(["flow", "ok1"]);
    await expect(error).toHaveCount(0);
    expect(updates(stack.mutations)).toHaveLength(0);
  });
}
