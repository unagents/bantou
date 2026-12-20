import { test, expect, openPhoneActions } from "./fixtures";
import { MODEL_KINDS } from "../../ui/e2e/agent-model.shared";
import { arrowsMoveSelects, chooseByKeyboard } from "../../ui/e2e/select-keyboard.shared";

// AP13-3: the session's model is chosen from the agent's list (no free input) — the same scene as the desktop's session-model-pick.spec.ts.

test.afterEach(({ stack }) => { stack.center.tools.delete("agent_list"); });

export function sessionModelPickTests(sizes: readonly (readonly [string, { width: number; height: number }])[]) {
for (const [label, size] of sizes) {
  test(`${label}: labelled select, keyboard choice, saved; no free input`, async ({ page, stack }) => {
    await page.setViewportSize(size);
    stack.center.tools.set("agent_list", MODEL_KINDS);
    stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true);
    stack.center.tools.set("session_list", [{ name: "pk", state: "connected" }]);
    const arrows = await arrowsMoveSelects(page);
    await page.goto("/s/pk");
    if (size.width < 700) await openPhoneActions(page);
    await page.getByTestId("session-settings-open").first().click();
    const dlg = page.getByRole("dialog").last();
    const sel = dlg.getByTestId("settings-model-input-select");
    await expect(sel).toBeVisible();
    await expect(dlg.getByLabel("モデル", { exact: true })).toBeVisible();
    await expect(dlg.locator("input[data-testid=settings-model-input]")).toHaveCount(0);
    await chooseByKeyboard(page, expect, sel, { arrows, downs: 2, value: "opus", label: "Opus", other: { value: "sonnet", label: "Sonnet" } });
    const box = await sel.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
    // wide enough to read the name: at phone width the buttons go to the next line
    expect(box!.width).toBeGreaterThanOrEqual(190);
    await dlg.getByTestId("settings-model-save").click();
    await expect(dlg.getByTestId("settings-model-current")).toContainText("Opus");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables.model)).toEqual(["opus"]);
  });
}
}

export function sessionModelPickOrphan() {
test("a saved model not in the list is shown as unusable and not replaced", async ({ page, stack }) => {
  stack.center.tools.set("agent_list", MODEL_KINDS);
  stack.setAgentsV2(true); stack.setAgents112(true); stack.setAgentsModel(true);
  stack.center.tools.set("session_list", [{ name: "orph", state: "connected", model: "retired-1" }]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/s/orph");
  await page.getByTestId("session-settings-open").first().click();
  const dlg = page.getByRole("dialog").last();
  await expect(dlg.getByTestId("settings-model-input-select")).toHaveValue("retired-1");
  await expect(dlg.getByTestId("settings-model-input-notice")).toHaveText("このモデルは、いま選べるモデルの一覧にありません。選び直してください");
  await expect(dlg.getByTestId("settings-model-save")).toBeDisabled();
});
}
