import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { E2E_DIR } from "./paths";
import { boardSeed } from "./seed";

// The center view's OpenSpec tab: a schema added from a local schema.yml / schema.yaml (#108). The file is picked with the browser's
// file dialog, becomes an unsaved row holding the file's text as it is, and only the dialog's save sends it.
type Call = { cmd: string; args?: Record<string, unknown> };
type Mock = { centerCommonSettings: Record<string, unknown>; centerCommonSettingsError?: string; calls: Call[] };
type Def = { schema: string; templates: Record<string, string> };

const updates = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.calls.filter((c) => c.cmd === "center_call" && (c.args as { name?: string }).name === "center_settings_update"),
  );
const sentSchemas = async (page: Page) =>
  (await updates(page)).map((c) => (c.args as { arguments: { settings: { guardrailSchemas: Record<string, Def> } } }).arguments.settings.guardrailSchemas);
const setSaveError = (page: Page, message: string) =>
  page.evaluate((m) => {
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerCommonSettingsError = m;
  }, message);

const FIXTURE_BYTES = readFileSync(resolve(E2E_DIR, "../../ui/test/fixtures/openspec-spec-driven/schema.yaml"));
const FIXTURE = FIXTURE_BYTES.toString("utf8");

const FLOW = `name: flow
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: why
    template: proposal.md
    instruction: write it
    requires: []
apply:
  requires:
    - proposal
  tracks: tasks.md
  instruction: do it
`;
const SAVED = { guardrailSchemas: { flow: { schema: FLOW, templates: { "proposal.md": "# P" } } } };

const file = (name: string, body: string | Buffer) => ({ name, mimeType: "application/yaml", buffer: typeof body === "string" ? Buffer.from(body, "utf8") : body });
const pick = (dlg: Locator, f: ReturnType<typeof file> | []) => dlg.getByTestId("center-guardrail-import-file").setInputFiles(f);
const names = (dlg: Locator) => dlg.getByTestId("center-guardrail-open");
const importError = (dlg: Locator) => dlg.getByTestId("center-guardrail-import-error");
const dirty = (dlg: Locator) => dlg.getByTestId("center-tab-dirty-openspec");
const stepIds = (dlg: Locator) => dlg.getByTestId("center-guardrail-step-id").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

async function openTab(page: Page) {
  await page.getByTestId("open-center").click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg).toHaveAttribute("data-view", "center");
  await dlg.getByRole("tab", { name: "OpenSpec", exact: true }).click();
  await expect(dlg.getByTestId("center-openspec-section")).toBeVisible();
  return dlg;
}
async function openOpenSpec(page: Page, settings: Record<string, unknown>) {
  await page.goto("/");
  await page.evaluate((s) => {
    (window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__.centerCommonSettings = s;
  }, settings);
  return openTab(page);
}
/** The YAML view of the open schema (switched to when the steps are shown). */
async function yamlText(dlg: Locator) {
  const text = dlg.getByTestId("center-guardrail-text");
  if (!(await text.isVisible())) await dlg.getByTestId("center-guardrail-mode").click();
  await expect(text).toBeVisible();
  return text;
}

test.use({ seed: boardSeed });

test.describe("OpenSpec tab: a schema added from a YAML file", () => {
  for (const name of ["schema.yaml", "schema.yml"]) {
    test(`${name}: the button opens the file dialog; the row is added and opened, kept as it was read, sent only by the save, shown again after`, async ({ page }) => {
      const dlg = await openOpenSpec(page, SAVED);
      await expect(names(dlg)).toHaveText(["flow"]);
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), dlg.getByTestId("center-guardrail-import").click()]);
      expect(chooser.isMultiple()).toBe(false);
      await chooser.setFiles(file(name, FIXTURE_BYTES));

      // the name is the YAML's, not the file's; the new row is the open one
      await expect(names(dlg)).toHaveText(["flow", "spec-driven"]);
      await expect(importError(dlg)).toHaveCount(0);
      await expect(dlg.getByTestId("center-guardrail-editor")).toContainText("spec-driven");
      await expect.poll(() => stepIds(dlg)).toEqual(["proposal", "specs", "design", "tasks"]);
      await expect(dlg.getByTestId("center-guardrail-apply-tracks")).toHaveValue("tasks.md");
      await expect(dlg.getByTestId("center-guardrail-template-note")).toContainText("テンプレートは別途登録してください");
      await expect(dlg.getByTestId("center-guardrail-template-note")).toContainText("proposal.md, spec.md, design.md, tasks.md");
      await expect(dlg.getByTestId("center-guardrail-template")).toHaveCount(0);
      await expect(dirty(dlg)).toHaveText("未保存");
      await expect(await yamlText(dlg)).toHaveValue(FIXTURE);
      await dlg.getByTestId("center-guardrail-mode").click();
      await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(4);

      // nothing went to the center by the import; one save sends only the new name, the text as it was read
      expect(await updates(page)).toHaveLength(0);
      await dlg.getByTestId("settings-save").click();
      await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
      const sent = await sentSchemas(page);
      expect(sent).toHaveLength(1);
      expect(Object.keys(sent[0]!)).toEqual(["spec-driven"]);
      expect(sent[0]!["spec-driven"]!.schema).toBe(FIXTURE);
      expect(sent[0]!["spec-driven"]!.templates).toEqual({});

      // read again from the center: the same name and content
      await expect(dlg).toBeHidden();
      const again = await openTab(page);
      const row = names(again).filter({ hasText: "spec-driven" });
      await expect(row).toHaveCount(1);
      if ((await again.getByTestId("center-guardrail-editor").count()) === 0) await row.click();
      await expect(again.getByTestId("center-guardrail-editor")).toContainText("spec-driven");
      await expect.poll(() => stepIds(again)).toEqual(["proposal", "specs", "design", "tasks"]);
      await expect(await yamlText(again)).toHaveValue(FIXTURE);
      await expect(dirty(again)).toHaveCount(0);
      expect(await updates(page)).toHaveLength(1);
    });
  }

  test("a BOM, CRLF, comments and unknown keys are kept byte for byte; the text is not drawn as HTML", async ({ page }) => {
    const body =
      "\uFEFF" +
      [
        '# head comment <img id="pwn" src="x">',
        "name: crlf.flow_1",
        "version: 1",
        "x-unknown:",
        "  keep: [1, 2]   # trailing comment",
        "artifacts:",
        "  - id: one",
        "    generates: one.md",
        "    description: <b id=\"pwn2\">d</b>",
        "    template: one.md",
        "    instruction: i",
        "    requires: []",
        "apply:",
        "  requires: [one]",
        "  tracks: tasks.md",
        "",
      ].join("\r\n");
    const dlg = await openOpenSpec(page, SAVED);
    await pick(dlg, file("my-team.YAML", body));
    await expect(names(dlg)).toHaveText(["flow", "crlf.flow_1"]);
    await expect(dlg.getByTestId("center-guardrail-editor")).toContainText("crlf.flow_1");
    await expect.poll(() => stepIds(dlg)).toEqual(["one"]);
    await expect(page.locator("#pwn, #pwn2")).toHaveCount(0);
    expect(await updates(page)).toHaveLength(0);
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = await sentSchemas(page);
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]!)).toEqual(["crlf.flow_1"]);
    expect(sent[0]!["crlf.flow_1"]!.schema).toBe(body);
  });

  test("refused files, a cancelled dialog and picking again leave the draft as it was; nothing is sent", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    const refused: [string, string | Buffer, RegExp][] = [
      ["schema.yml", "name: flow\nversion: 9\n", /重なっている: flow/],
      ["schema.yml", "", /ファイルが空/],
      ["schema.yaml", " \n\n", /ファイルが空/],
      ["schema.yml", "name: a\nartifacts: [\n  - id: a\n", /YAML が読めない/],
      ["schema.yml", "name: a\n---\nname: b\n", /YAML 文書が複数ある/],
      ["schema.yml", "name: a\nname: b\n", /キーが重なっている/],
      ["schema.yml", "- name: a\n", /一番上が key: value の形でない/],
      ["schema.yml", "version: 1\n", /name が無い/],
      ["schema.yml", "name: 123\n", /name が文字列でない/],
      ["schema.yml", "name: a/b\n", /英数字で始まり/],
      ["schema.yml", Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x3a, 0x20, 0xff, 0xfe]), /UTF-8 として読めない/],
      ["schema.txt", "name: fromtxt\n", /拡張子/],
    ];
    for (const [name, body, why] of refused) {
      await pick(dlg, file(name, body));
      await expect(importError(dlg), `${name}: ${why}`).toContainText(why);
      await expect(importError(dlg)).toContainText("追加しなかった");
      await expect(names(dlg)).toHaveText(["flow"]);
      await expect(dlg.getByTestId("center-guardrail-editor")).toHaveCount(0);
      await expect(dirty(dlg)).toHaveCount(0);
    }
    // the dialog opened and closed with no file, and a change with no file: nothing changes
    await Promise.all([page.waitForEvent("filechooser"), dlg.getByTestId("center-guardrail-import").click()]);
    await pick(dlg, []);
    await expect(names(dlg)).toHaveText(["flow"]);
    await expect(dirty(dlg)).toHaveCount(0);

    // a name of a row not saved yet is refused too
    await dlg.getByTestId("center-guardrail-name").fill("draft1");
    await dlg.getByTestId("center-guardrail-add").click();
    await expect(names(dlg)).toHaveText(["flow", "draft1"]);
    await pick(dlg, file("schema.yml", "name: draft1\n"));
    await expect(importError(dlg)).toContainText("重なっている: draft1");
    await expect(names(dlg)).toHaveText(["flow", "draft1"]);

    // after the failures a good file is added; the same file again is refused (no second row, no rename)
    const ok = file("schema.yml", "name: ok1\nversion: 1\n");
    await pick(dlg, ok);
    await expect(names(dlg)).toHaveText(["flow", "draft1", "ok1"]);
    await expect(importError(dlg)).toHaveCount(0);
    await pick(dlg, ok);
    await expect(importError(dlg)).toContainText("重なっている: ok1");
    await expect(names(dlg)).toHaveText(["flow", "draft1", "ok1"]);
    await expect(await yamlText(dlg)).toHaveValue("name: ok1\nversion: 1\n");
    expect(await updates(page)).toHaveLength(0);
  });

  test("a file that cannot be read adds nothing and can be picked again; of 2 picks in a row only the last is added", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    await page.evaluate(() => {
      const proto = File.prototype as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
      proto.arrayBuffer = function () {
        delete proto.arrayBuffer;
        return Promise.reject(new Error("cannot read"));
      };
    });
    const f = file("schema.yml", "name: later\n");
    await pick(dlg, f);
    await expect(importError(dlg)).toContainText("ファイルを読めなかった");
    await expect(names(dlg)).toHaveText(["flow"]);
    await expect(dirty(dlg)).toHaveCount(0);
    await pick(dlg, f);
    await expect(names(dlg)).toHaveText(["flow", "later"]);
    await expect(importError(dlg)).toHaveCount(0);

    // the first read is slow: the pick after it wins, the slow one adds nothing when it ends
    await page.evaluate(() => {
      const proto = File.prototype as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
      const orig = Blob.prototype.arrayBuffer;
      proto.arrayBuffer = function (this: Blob) {
        delete proto.arrayBuffer;
        const w = window as unknown as { __releaseSlow?: () => void; __slowDone?: boolean };
        return new Promise<void>((r) => (w.__releaseSlow = r)).then(() => orig.call(this)).finally(() => (w.__slowDone = true));
      };
    });
    await pick(dlg, file("a.yml", "name: slow\n"));
    await pick(dlg, file("b.yml", "name: fast\n"));
    await expect(names(dlg)).toHaveText(["flow", "later", "fast"]);
    // the slow read is let go only now, and its end is waited for: what it would add is seen
    await page.evaluate(() => (window as unknown as { __releaseSlow: () => void }).__releaseSlow());
    await page.waitForFunction(() => (window as unknown as { __slowDone?: boolean }).__slowDone === true);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    await expect(names(dlg)).toHaveText(["flow", "later", "fast"]);
    await expect(dlg.getByTestId("center-guardrail-editor")).toContainText("fast");
    await expect(dlg.getByTestId("center-guardrail-import")).toBeEnabled();
    expect(await updates(page)).toHaveLength(0);
  });

  test("a read that ends after the dialog was closed adds nothing to the dialog opened again", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    await page.evaluate(() => {
      const proto = File.prototype as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> };
      const orig = Blob.prototype.arrayBuffer;
      proto.arrayBuffer = function (this: Blob) {
        delete proto.arrayBuffer;
        const w = window as unknown as { __releaseSlow?: () => void; __slowDone?: boolean };
        return new Promise<void>((r) => (w.__releaseSlow = r)).then(() => orig.call(this)).finally(() => (w.__slowDone = true));
      };
    });
    await pick(dlg, file("schema.yml", "name: late\n"));
    await page.waitForFunction(() => typeof (window as unknown as { __releaseSlow?: () => void }).__releaseSlow === "function");
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    const again = await openTab(page);
    await expect(names(again)).toHaveText(["flow"]);
    // the read started in the closed dialog ends only now
    await page.evaluate(() => (window as unknown as { __releaseSlow: () => void }).__releaseSlow());
    await page.waitForFunction(() => (window as unknown as { __slowDone?: boolean }).__slowDone === true);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
    await expect(names(again)).toHaveText(["flow"]);
    await expect(dirty(again)).toHaveCount(0);
    await expect(again.getByTestId("center-guardrail-import")).toBeEnabled();
    expect(await updates(page)).toHaveLength(0);
  });

  test("a correct YAML with an anchor and an alias opens as text, its content kept", async ({ page }) => {
    const body = "name: anchored\nx-req: &r []\nartifacts:\n  - id: a\n    generates: a.md\n    requires: *r\napply:\n  requires: [a]\n  tracks: tasks.md\n";
    const dlg = await openOpenSpec(page, SAVED);
    await pick(dlg, file("schema.yaml", body));
    await expect(names(dlg)).toHaveText(["flow", "anchored"]);
    await expect(importError(dlg)).toHaveCount(0);
    await expect(dlg.getByTestId("center-guardrail-text")).toHaveValue(body);
    await expect(dlg.getByTestId("center-guardrail-step")).toHaveCount(0);
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = await sentSchemas(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ anchored: { schema: body, templates: {} } });
  });

  test("templates are registered by hand: the note names the ones not registered, and a registered one goes with the save", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    await pick(dlg, file("schema.yaml", FIXTURE_BYTES));
    const note = dlg.getByTestId("center-guardrail-template-note");
    await expect(note).toContainText("proposal.md, spec.md, design.md, tasks.md");
    await dlg.getByTestId("center-guardrail-template-add").click();
    await dlg.getByTestId("center-guardrail-template-path").fill("proposal.md");
    await dlg.getByTestId("center-guardrail-template-body").fill("# Proposal");
    await dlg.getByTestId("center-guardrail-template-body").blur();
    await expect(note).toContainText("spec.md, design.md, tasks.md");
    await expect(note).not.toContainText("proposal.md");
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = await sentSchemas(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ "spec-driven": { schema: FIXTURE, templates: { "proposal.md": "# Proposal" } } });
  });

  test("a save that fails keeps the added row; the next save sends it", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    await pick(dlg, file("schema.yml", "name: retry\nversion: 1\n"));
    await expect(names(dlg)).toHaveText(["flow", "retry"]);
    await setSaveError(page, "書けない");
    await dlg.getByTestId("settings-save").click();
    await expect(dlg.getByTestId("settings-error")).toBeVisible();
    await expect(dlg).toBeVisible();
    await expect(names(dlg)).toHaveText(["flow", "retry"]);
    await expect(dirty(dlg)).toHaveText("未保存");
    await setSaveError(page, "");
    await dlg.getByTestId("settings-save").click();
    await expect(page.getByText("設定を保存した", { exact: true }).first()).toBeVisible();
    const sent = await sentSchemas(page);
    expect(sent.at(-1)).toEqual({ retry: { schema: "name: retry\nversion: 1\n", templates: {} } });
  });

  test("closing without saving sends nothing and drops the added row", async ({ page }) => {
    const dlg = await openOpenSpec(page, SAVED);
    await pick(dlg, file("schema.yml", "name: dropped\n"));
    await expect(names(dlg)).toHaveText(["flow", "dropped"]);
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    expect(await updates(page)).toHaveLength(0);
    const again = await openTab(page);
    await expect(names(again)).toHaveText(["flow"]);
    await expect(dirty(again)).toHaveCount(0);
  });
});
