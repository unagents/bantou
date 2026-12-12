import { test, expect } from "./fixtures";

// The phone list opens no session, and /s/<name> opens that one alone: a sleeping first session is not woken by either.
test.describe("phone width: only the opened session is woken", () => {
  const sleepFirst = (stack: Parameters<Parameters<typeof test>[2]>[0]["stack"]) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "stopped", sleeping: true },
      { name: "beta", state: "connected" },
    ]);
  };
  const wakes = (stack: Parameters<Parameters<typeof test>[2]>[0]["stack"]) => stack.mutations.filter((m) => m.name === "wakeSession").map((m) => m.variables.name);

  test("the list (/) wakes nothing", async ({ page, stack }) => {
    sleepFirst(stack);
    await page.goto("/");
    await expect(page.locator('[data-testid="session-row"], [data-testid="side-row"]').first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(wakes(stack)).toEqual([]);
  });

  test("/s/beta wakes nothing else, /s/alpha wakes alpha", async ({ page, stack }) => {
    sleepFirst(stack);
    await page.goto("/s/beta");
    await expect(page.getByTestId("terminal-page")).toBeVisible();
    await page.waitForTimeout(500);
    expect(wakes(stack)).toEqual([]);
    await page.goto("/s/alpha");
    await expect.poll(() => wakes(stack)).toEqual(["alpha"]);
  });
});
