import { expect, test } from "./fixtures";

test.describe("session list: the state cannot be read", () => {
  test("a connected session whose activity is unknown shows 状態不明 after 5 s, counted nowhere", async ({ page, stack }) => {
    const list = (unknown: Record<string, unknown>) =>
      stack.center.tools.set("session_list", [
        { name: "alpha", state: "connected", activity: "unknown", ...unknown },
        { name: "beta", state: "connected", activity: "idle" },
        { name: "gamma", state: "connected", activity: null },
      ]);
    list({});
    await page.clock.install();
    await page.goto("/");
    const row = (n: string) => page.locator(`[data-testid="side-row"][data-name="${n}"]`);
    const mark = (n: string) => row(n).getByTestId("session-activity");
    const count = (k: string) => page.getByTestId(`session-activity-summary-${k}`);
    await expect(mark("beta")).toHaveAttribute("data-activity", "idle");
    // right after connecting: nothing yet
    await expect(mark("alpha")).toHaveCount(0);
    await page.clock.fastForward(6000);
    await expect(mark("alpha")).toHaveAttribute("data-activity", "unknown");
    await expect(mark("alpha")).toHaveAttribute("title", "状態不明: 作業状態を読み取れない");
    await expect(mark("alpha")).toHaveAttribute("aria-label", "状態不明: 作業状態を読み取れない");
    await expect(mark("alpha").locator("[aria-hidden]")).not.toHaveClass(/text-(error|warning)/);
    // an older center without the field: nothing
    await expect(mark("gamma")).toHaveCount(0);
    await expect(count("idle")).toHaveAttribute("data-count", "1");
    await expect(count("needs-input")).toHaveAttribute("data-count", "0");
    await expect(count("progress")).toHaveAttribute("data-count", "0");
    // stopped / starting: nothing
    list({ state: "stopped" });
    await stack.pushSessionsEvent("activity", "alpha");
    await expect(row("alpha")).toBeVisible();
    await expect(mark("alpha")).toHaveCount(0);
  });
});
