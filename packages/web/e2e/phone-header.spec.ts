import { test, expect } from "./fixtures";

// Phone session page header: row 1 = back, name, model mark, ctx bar + "NN%"; row 2 = state mark, settings, sleep, remote.
const usage = (percent: number) => ({ usedTokens: percent * 10, windowTokens: 1000, percent, updatedAt: "2026-11-03T10:00:00.000Z" });
const LONG = "long-session-name-forty-characters-00040";

for (const [w, h] of [[390, 844], [360, 740], [320, 640]] as const) {
  test.describe(`phone header ${w}px`, () => {
    test.use({ viewport: { width: w, height: h } });

    test("remote is in row 2, ctx is a bar + percent only", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: "alpha", state: "connected", contextUsage: usage(22) }]);
      await page.goto("/s/alpha");
      const bar = page.getByTestId("session-bar");
      const tools = page.getByTestId("phone-session-tools");
      await expect(bar.getByTestId("session-remote-open")).toHaveCount(0);
      await expect(tools.getByTestId("session-remote-open")).toBeVisible();
      const ctx = bar.getByTestId("context-usage");
      await expect(ctx).toHaveAttribute("role", "meter");
      await expect(ctx).toHaveAttribute("aria-label", "context の使用量 22%");
      await expect(ctx).toHaveText("22%");
      await expect(ctx).not.toContainText(/ctx|残り|context/);
      const barBox = (await ctx.getByTestId("context-usage-bar").boundingBox())!;
      expect(barBox.width).toBeGreaterThanOrEqual(40);
      expect(barBox.width).toBeLessThanOrEqual(64);
      expect(barBox.height).toBeLessThanOrEqual(8);
      // measured rects
      const rects: Record<string, unknown> = {};
      for (const id of ["session-bar", "context-usage", "session-settings-open", "session-sleep", "session-remote-open"]) {
        const b = (await page.getByTestId(id).first().boundingBox())!;
        rects[id] = [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(w);
      }
      console.log(`RECTS ${w}`, JSON.stringify(rects));
      // tools row: one line (all buttons on the same y)
      const ys = await tools.locator("button").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(new Set(ys).size).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });

    test("remote opens the same dialog", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await page.getByTestId("phone-session-tools").getByTestId("session-remote-open").click();
      await expect(page.getByRole("dialog")).toBeVisible();
    });

    test("no usage: no bar, no number", async ({ page, stack }) => {
      stack.setSessions(["alpha"]);
      await page.goto("/s/alpha");
      await expect(page.getByTestId("session-bar")).toBeVisible();
      await expect(page.getByTestId("context-usage")).toHaveCount(0);
      await expect(page.getByTestId("session-bar")).not.toContainText("?");
    });

    test("a long name is cut, ctx stays visible", async ({ page, stack }) => {
      stack.center.tools.set("session_list", [{ name: LONG, state: "connected", model: "claude-model-name-that-is-sixty-characters-long-0123456789ab", contextUsage: usage(100) }]);
      await page.goto(`/s/${LONG}`);
      const ctx = page.getByTestId("session-bar").getByTestId("context-usage");
      await expect(ctx).toHaveText("100%");
      const b = (await ctx.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(w);
      expect((await page.getByTestId("context-usage-bar").boundingBox())!.width).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
