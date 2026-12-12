import { test, expect } from "./fixtures";

// PC width: one board for `/` and `/s/<name>`. A row click only moves the URL (replace), so the board is not mounted
// again: the activity filter stays, and the approvals subscription and the list read are not asked for again.
test.describe("PC width: the board stays across rows", () => {
  test("a row click keeps the filter and does not subscribe / read the list again", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "connected", activity: "needs-input" },
      { name: "beta", state: "connected", activity: "idle" },
      { name: "gamma", state: "connected", activity: "needs-input" },
    ]);
    // counted on the center's side: every GraphQL request the web's backend made for this page
    const queries = () => stack.center.log.map((l) => String((l.body as { query?: string } | undefined)?.query ?? ""));
    const count = () => ({
      approvalSubs: queries().filter((q) => /^\s*subscription/.test(q) && /approvalsChanged/.test(q)).length,
      listReads: queries().filter((q) => /^\s*query/.test(q) && /sessions\s*\{/.test(q)).length,
      ledgerReads: queries().filter((q) => /pendingApprovals/.test(q)).length,
    });
    await page.goto("/");
    const row = (n: string) => page.locator(`[data-testid="side-row"][data-name="${n}"]`);
    await expect(row("alpha")).toHaveAttribute("aria-current", "true");
    await page.getByTestId("session-activity-summary-needs-input").click();
    await expect(page.getByTestId("side-row")).toHaveCount(2);
    await page.waitForTimeout(500);
    const before = count();
    expect(before.approvalSubs).toBeGreaterThan(0);
    expect(before.listReads).toBeGreaterThan(0);
    await row("gamma").click();
    await expect(page).toHaveURL(/\/s\/gamma$/);
    await expect(row("gamma")).toHaveAttribute("aria-current", "true");
    await row("alpha").click();
    await expect(page).toHaveURL(/\/s\/alpha$/);
    await expect(row("alpha")).toHaveAttribute("aria-current", "true");
    await page.waitForTimeout(500);
    await expect(page.getByTestId("side-row")).toHaveCount(2);
    await expect(page.getByTestId("session-activity-summary-needs-input")).toHaveAttribute("aria-pressed", "true");
    // a pointer-down reads the list once by design (useSessionRefresh): one per click, no start-up reads on top
    expect(count()).toEqual({ ...before, listReads: before.listReads + 2 });
  });

  test("row clicks replace the URL; reload and back / forward pick the URL's session", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta", "a_b-C1"]);
    await page.goto("/s/beta");
    const row = (n: string) => page.locator(`[data-testid="side-row"][data-name="${n}"]`);
    await expect(row("beta")).toHaveAttribute("aria-current", "true");
    await page.goto("/s/alpha");
    await expect(row("alpha")).toHaveAttribute("aria-current", "true");
    await row("a_b-C1").click();
    await expect(page).toHaveURL(/\/s\/a_b-C1$/);
    await page.reload();
    await expect(row("a_b-C1")).toHaveAttribute("aria-current", "true");
    // the click replaced /s/alpha: back goes to /s/beta
    await page.goBack();
    await expect(page).toHaveURL(/\/s\/beta$/);
    await expect(row("beta")).toHaveAttribute("aria-current", "true");
    await page.goForward();
    await expect(page).toHaveURL(/\/s\/a_b-C1$/);
    await expect(row("a_b-C1")).toHaveAttribute("aria-current", "true");
  });

  test("/ picks the first session", async ({ page, stack }) => {
    stack.setSessions(["alpha", "beta"]);
    await page.goto("/");
    await expect(page.locator('[data-testid="side-row"][data-name="alpha"]')).toHaveAttribute("aria-current", "true");
  });

  test("/s/<name> wakes that sleeping session only", async ({ page, stack }) => {
    stack.center.tools.set("session_list", [
      { name: "alpha", state: "stopped", sleeping: true },
      { name: "beta", state: "stopped", sleeping: true },
    ]);
    await page.goto("/s/beta");
    await expect.poll(() => stack.mutations.filter((m) => m.name === "wakeSession").map((m) => m.variables.name)).toEqual(["beta"]);
    await page.waitForTimeout(500);
    expect(stack.mutations.filter((m) => m.name === "wakeSession").map((m) => m.variables.name)).toEqual(["beta"]);
  });
});
