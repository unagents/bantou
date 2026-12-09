import { expect, test } from "./fixtures";

test.describe("session list: starting → connected", () => {
  test("the center's changed notice on connected makes the list refetch: the mark shows and the summary counts it", async ({ page, stack }) => {
    const list = (state: string, activity: string | null) =>
      stack.center.tools.set("session_list", [
        { name: "alpha", state, activity },
        { name: "beta", state: "connected", activity: "working" },
      ]);
    list("starting", null);
    await page.goto("/");
    const row = (n: string) => page.locator(`[data-testid="side-row"][data-name="${n}"]`);
    const mark = (n: string) => row(n).getByTestId("session-activity");
    const count = (k: string) => page.getByTestId(`session-activity-summary-${k}`);
    await expect(mark("beta")).toHaveAttribute("data-activity", "working");
    await expect(mark("alpha")).toHaveCount(0);
    await expect(count("idle")).toHaveAttribute("data-count", "0");
    // the center goes connected / idle; until it says so the screen keeps the starting list
    list("connected", "idle");
    await page.waitForTimeout(500);
    await expect(mark("alpha")).toHaveCount(0);
    // the one notice the center sends on connected
    await stack.pushSessionsEvent("changed", "alpha");
    await expect(mark("alpha")).toHaveAttribute("data-activity", "idle");
    await expect(count("idle")).toHaveAttribute("data-count", "1");
  });
});
