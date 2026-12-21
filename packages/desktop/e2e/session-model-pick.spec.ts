// AP13-1: the session's model is chosen from the agent's list (no free input): label, keyboard, unusable saved value, older center.
import type { Page } from "@playwright/test";

import { arrowsMoveSelects, chooseByKeyboard } from "../../ui/e2e/select-keyboard.shared";
import { expect, pickSession, test } from "./fixtures";
import { boardSeed } from "./seed";

type Mock = { centerSessions: Record<string, unknown>[]; centerSessionsChanged: (r?: string | null, n?: string | null) => void; setModelRequests: { model: unknown }[]; centerWithoutAgents: boolean };
const withMock = <T, A = undefined>(page: Page, fn: (m: Mock, a: A) => T, arg?: A) =>
  page.evaluate(([src, a]) => new Function("m", "a", `return (${src})(m, a)`)((window as unknown as { __BANTOU_MOCK__: Mock }).__BANTOU_MOCK__, a), [fn.toString(), arg] as [string, A | undefined]) as Promise<T>;
const put = (page: Page, e: Record<string, unknown>) =>
  withMock(page, (m, x) => { m.centerSessions.push({ path: "/x", state: "connected", pid: 1, sessionUrl: null, startedAt: null, source: "session", ...x }); m.centerSessionsChanged("changed", x.name as string); }, e);
const open = async (page: Page, name: string) => {
  await pickSession(page, name);
  await page.locator(`[data-testid=session-settings-open][data-name="${name}"]`).click();
  const dlg = page.getByTestId("settings-dialog");
  await expect(dlg.getByTestId("settings-model")).toBeVisible();
  return dlg;
};

test.describe("session model choice", () => {
  test.use({ seed: boardSeed });
  for (const [label, size] of [["PC", { width: 1280, height: 800 }], ["390", { width: 390, height: 800 }], ["320", { width: 320, height: 700 }]] as const) {
    test(`${label}: labelled select, keyboard choice, saved; no free input`, async ({ page }) => {
      await page.setViewportSize(size);
      const arrows = await arrowsMoveSelects(page);
      await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
      await put(page, { name: "pk", model: null });
      const dlg = await open(page, "pk");
      const sel = dlg.getByTestId("settings-model-input-select");
      await expect(sel).toBeVisible();
      await expect(dlg.getByLabel("モデル", { exact: true })).toBeVisible();
      await expect(dlg.locator("input[data-testid=settings-model-input]")).toHaveCount(0);
      await chooseByKeyboard(page, expect, sel, { arrows, downs: 2, value: "opus", label: "opus", other: { value: "sonnet", label: "sonnet" } });
      const box = await sel.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
      await dlg.getByTestId("settings-model-save").click();
      await expect(dlg.getByTestId("settings-model-current")).toContainText("opus");
      expect((await withMock(page, (m) => m.setModelRequests.map((r) => r.model)))).toEqual(["opus"]);
    });
  }

  test("a saved model not in the list is shown as unusable and not replaced", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await put(page, { name: "orph", model: "retired-1" });
    const dlg = await open(page, "orph");
    await expect(dlg.getByTestId("settings-model-input-select")).toHaveValue("retired-1");
    await expect(dlg.getByTestId("settings-model-input-notice")).toHaveText("このモデルは、いま選べるモデルの一覧にありません。選び直してください");
    await expect(dlg.getByTestId("settings-model-save")).toBeDisabled();
  });

  test("an older center without lists: the list cannot be had, the model stays as it is", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => { (window as unknown as { __BANTOU_MOCK__: { agentsModel: boolean } }).__BANTOU_MOCK__.agentsModel = true; });
    await put(page, { name: "oldc", model: "opus" });
    await withMock(page, (m) => { m.centerWithoutAgents = true; });
    const dlg = await open(page, "oldc");
    await expect(dlg.getByTestId("settings-model-input-old")).toContainText("一覧を取れません");
    await expect(dlg.getByTestId("settings-model-current")).toContainText("opus");
  });
});
