import { test, expect } from "./fixtures";

const approvalSubs = (page: import("@playwright/test").Page) => {
  const n = { count: 0 };
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/graphql" && /approvalsChanged/.test(r.postData() ?? "")) n.count++;
  });
  return n;
};

test.describe("PC width: one board, a missing session, a width change", () => {
  test("a URL of a session the center does not have says so and shows no other session", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/s/ghost");
    await expect(page.getByTestId("session-missing")).toContainText("その session は無い");
    await expect(page.getByTestId("session-main")).toHaveCount(0);
    await expect(page.locator('[data-testid="side-row"][aria-current="true"]')).toHaveCount(0);
  });

  test("the approvals subscription is asked for once", async ({ page, stack }) => {
    stack.setSessions(["alpha"]);
    const subs = approvalSubs(page);
    await page.goto("/");
    await expect(page.getByTestId("session-main")).toBeVisible();
    await page.waitForTimeout(500);
    expect(subs.count).toBe(1);
  });

  test("PC → phone → PC keeps the picked session and wakes it once", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected" },
      { name: "beta", state: "stopped", sleeping: true },
    ]);
    await page.goto("/");
    await page.locator('[data-testid="side-row"][data-name="beta"]').click();
    await expect(page).toHaveURL(/\/s\/beta$/);
    await expect.poll(() => stack.mutations.filter((m) => m.name === "wakeSession").length).toBe(1);
    await page.setViewportSize({ width: 412, height: 800 });
    await expect(page.getByTestId("phone-session-page")).toBeVisible();
    await expect(page.getByTestId("session-bar-name")).toHaveText("beta");
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('[data-testid="side-row"][data-name="beta"]')).toHaveAttribute("aria-current", "true");
    await page.waitForTimeout(500);
    expect(stack.mutations.filter((m) => m.name === "wakeSession").length).toBe(1);
  });
});
