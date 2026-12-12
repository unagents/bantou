import { test, expect } from "./fixtures";

// PC width: the board stands for `/` and `/s/<name>` only; another URL is left to Nuxt's pages (none matches: a 404).
test("an unknown URL shows no board and picks no session", async ({ page, stack }) => {
  stack.setSessions(["alpha", "beta"]);
  // a single-page app: the server answers the shell, the 404 is what the app shows
  await page.goto("/foo");
  await expect(page.getByText("404").first()).toBeVisible();
  await expect(page.getByTestId("side-row")).toHaveCount(0);
  await expect(page.locator(".xterm")).toHaveCount(0);
  // `/` still shows the board
  await page.goto("/");
  await expect(page.getByTestId("side-row")).toHaveCount(2);
});
