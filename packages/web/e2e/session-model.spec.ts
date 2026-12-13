import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

// W33: the session's agent and model in its header (phone width), and the model changed from the settings dialog.
test.use({ viewport: { width: 390, height: 844 } });

const set = (stack: { center: { tools: Map<string, unknown> } }, rows: Record<string, unknown>[]) => stack.center.tools.set("session_list", rows);
const mark = (page: Page) => page.getByTestId("session-bar").getByTestId("session-model-mark");
const box = async (page: Page, id: string) => {
  const b = (await page.getByTestId(id).first().boundingBox())!;
  return { y: Math.round(b.y), x: Math.round(b.x), h: Math.round(b.height), w: Math.round(b.width) };
};

test.describe("phone: the session's model", () => {
  test.afterEach(({ stack }) => void stack.center.tools.delete("set_model_error"));

  test("the header shows the agent and the model (the default too), in one line", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }, { name: "beta", state: "connected", agent: "codex", capabilities: { label: "Codex", remoteUrl: false, backgroundCount: false, outputStyle: false, instructions: "none" }, model: "gpt-5" }]);
    await page.goto("/s/alpha");
    await expect(mark(page)).toBeVisible();
    await expect(mark(page).getByTestId("session-model-agent")).toHaveText("Claude");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
    const bar = await box(page, "session-bar");
    const name = await box(page, "session-bar-name");
    const m = await box(page, "session-model-mark");
    // one line: the mark sits on the name's line, the bar is not taller than one row of buttons
    expect(Math.abs(m.y + m.h / 2 - (name.y + name.h / 2))).toBeLessThanOrEqual(2);
    expect(bar.h).toBeLessThanOrEqual(40);
    expect(m.x + m.w).toBeLessThanOrEqual(390);
    // the tabs and the attach button stay where they fit (inside the screen, under the header)
    for (const id of ["phone-tab-chat", "phone-tab-changes", "terminal-attach"]) {
      const b = await box(page, id);
      expect(b.x + b.w).toBeLessThanOrEqual(390);
      expect(b.y).toBeGreaterThan(bar.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    console.log(`phone header: bar=${JSON.stringify(bar)} tabs=${JSON.stringify(await box(page, "phone-session-tabs"))} attach=${JSON.stringify(await box(page, "terminal-attach"))}`);

    await page.goto("/s/beta");
    await expect(mark(page).getByTestId("session-model-agent")).toHaveText("Codex");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("gpt-5");
  });

  test("a long model name is cut, the header stays one line", async ({ page, stack }) => {
    const long = "claude-some-very-long-model-name-that-does-not-fit-20991231-preview";
    set(stack, [{ name: "alpha", state: "connected", model: long }]);
    await page.goto("/s/alpha");
    await expect(mark(page)).toHaveAttribute("data-model", long);
    const n = page.getByTestId("session-bar").getByTestId("session-model-name");
    expect(await n.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const bar = await box(page, "session-bar");
    expect(bar.h).toBeLessThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const id of ["session-settings-open", "phone-tab-changes", "terminal-attach"]) {
      const b = await box(page, id);
      expect(b.x + b.w).toBeLessThanOrEqual(390);
    }
  });

  test("the settings dialog changes the model (now), and back to the default", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    await page.goto("/s/alpha");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input").fill("claude-opus-4");
    await d.getByTestId("settings-model-when").getByText("今すぐ起こし直して反映する").click();
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-done")).toContainText("claude-opus-4");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables)).toEqual([{ name: "alpha", model: "claude-opus-4", restart: true }]);
    await expect(d.getByTestId("settings-model-current")).toContainText("claude-opus-4");
    await d.getByTestId("settings-model-default").click();
    await expect(d.getByTestId("settings-model-current")).toContainText("既定");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables).at(-1)).toMatchObject({ name: "alpha", model: null });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("既定");
  });

  test("the header's mark follows a saved model", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    await page.goto("/s/alpha");
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input").fill("claude-sonnet-4");
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-done")).toContainText("次の起動から");
    expect(stack.mutations.filter((x) => x.name === "setSessionModel").map((x) => x.variables)).toEqual([{ name: "alpha", model: "claude-sonnet-4", restart: false }]);
    await page.keyboard.press("Escape");
    await expect(mark(page).getByTestId("session-model-name")).toHaveText("claude-sonnet-4");
  });

  test("the center's error is shown in the dialog", async ({ page, stack }) => {
    set(stack, [{ name: "alpha", state: "connected" }]);
    stack.center.tools.set("set_model_error", "model を保存できなかった: e2e");
    await page.goto("/s/alpha");
    await page.getByTestId("session-settings-open").first().click();
    const d = page.getByRole("dialog").last();
    await d.getByTestId("settings-model-input").fill("nope");
    await d.getByTestId("settings-model-save").click();
    await expect(d.getByTestId("settings-model-error")).toContainText("model を保存できなかった: e2e");
    await expect(d.getByTestId("settings-model-current")).toContainText("既定");
  });
});
