import { test, expect } from "./fixtures";

test.describe("phone: a session that is not there, the list's marks, the bar's reach", () => {
  // The fake center is shared by the tests of a worker: put its reach back.
  test.beforeEach(({ stack }) => void stack.center.tools.delete("sessions_unreachable"));
  test.afterEach(({ stack }) => void stack.center.tools.delete("sessions_unreachable"));
  test("a URL of a session the center does not have says so and does not attach", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/ghost");
    await expect(page.getByTestId("session-missing")).toContainText("その session は無い");
    await expect(page.locator(".xterm")).toHaveCount(0);
    expect(stack.outputStreams("ghost")).toBe(0);
    await page.getByTestId("session-missing-back").click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("side-row")).toHaveCount(1);
  });

  test("while the center cannot be asked a session is not called missing, and the bar is the session's", async ({ page, stack }) => {
    stack.setSessions([]);
    stack.center.tools.set("sessions_unreachable", "center down" as never);
    await page.goto("/s/ghost");
    await expect(page.getByTestId("session-bar").getByTestId("session-unreachable")).toHaveText("つながらない");
    await expect(page.getByTestId("session-missing")).toHaveCount(0);
  });

  test("the bar's つながらない follows the session's group once the center is back", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    await page.goto("/s/alpha");
    const bar = page.getByTestId("session-bar");
    await expect(page.locator(".xterm").first()).toBeVisible();
    await expect(bar.getByTestId("session-unreachable")).toHaveCount(0);
    stack.center.tools.set("sessions_unreachable", "center down" as never);
    await stack.pushSessionsEvent("changed", "alpha");
    await page.reload();
    await expect(bar.getByTestId("session-unreachable")).toHaveText("つながらない");
    await expect(page.getByTestId("session-missing")).toHaveCount(0);
  });

  test("a list row shows the desktop row's marks: instructions, progress, sleeping", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected", instructions: true, activity: "idle", background: { subagents: 1, tasks: 0 }, contextUsage: { usedTokens: 1, windowTokens: 100, percent: 1, updatedAt: "2026-11-03T10:00:00.000Z" } },
      { name: "zzz", state: "stopped", sleeping: true, contextUsage: { usedTokens: 1, windowTokens: 100, percent: 1, updatedAt: "2026-11-03T10:00:00.000Z" } },
    ]);
    await page.goto("/");
    const alpha = page.locator('[data-testid="side-row"][data-name="alpha"]');
    const zzz = page.locator('[data-testid="side-row"][data-name="zzz"]');
    await expect(alpha.getByTestId("session-instructions-mark")).toHaveCount(1);
    await expect(alpha.getByTestId("session-progress")).toHaveCount(1);
    await expect(alpha.getByTestId("side-sleeping")).toHaveCount(0);
    await expect(zzz.getByTestId("side-sleeping")).toHaveText("スリープ");
    // As on the desktop's row: a sleeping session shows no context left.
    await expect(zzz.getByTestId("context-usage")).toHaveCount(0);
  });
});
