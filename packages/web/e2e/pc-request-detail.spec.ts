import { join } from "node:path";

import type { Page } from "@playwright/test";

import { test, expect } from "./fixtures";

// PC width (1280x800): a row of the Changes column opens the detail as a modal, not over the whole screen, and the Changes column
// stays. REQUEST_SHOTS=<dir> saves the screens.

const shot = async (page: Page, name: string) => {
  // wait out the modal's fade so the picture shows it settled
  if (process.env.REQUEST_SHOTS) await page.waitForTimeout(700);
  if (process.env.REQUEST_SHOTS) await page.screenshot({ path: join(process.env.REQUEST_SHOTS, `web-pc-${name}.png`) });
};

test("a row opens the detail as a modal; the Changes column stays; closing leaves the list as it was", async ({ page, stack }) => {
  stack.setSessions(["alpha"]);
  stack.center.tools.set("session_changes", [
    { name: "add-login", requirementId: "r1", title: "ログインを足す", status: "todo" },
    { name: "add-login", requirementId: "r2", title: "同じ change の別の依頼", status: "doing" },
  ]);
  stack.center.tools.set("request_details", { r1: { title: "ログインを足す", lane: "todo", change: "add-login", deletable: true }, r2: { title: "同じ change の別の依頼", lane: "doing" } } as never);
  stack.center.tools.set("request_contents", {} as never);
  stack.center.tools.set("request_delete_errors", {} as never);
  await page.goto("/s/alpha");
  const panel = page.getByTestId("changes-panel");
  await expect(panel.getByTestId("changes-item")).toHaveCount(2);
  await expect(panel.getByTestId("changes-item-status")).toHaveText(["todo", "doing"]);
  await shot(page, "list");
  const beforePanel = (await panel.boundingBox())!;
  await panel.getByTestId("changes-item-open").nth(1).click();
  await expect(page.getByTestId("request-detail")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("heading", { name: "同じ change の別の依頼" })).toBeVisible();
  const dialog = (await page.getByRole("dialog").boundingBox())!;
  expect(dialog.width).toBeLessThan(1280 * 0.9);
  expect(dialog.height).toBeLessThan(800);
  expect(stack.requestLog).toEqual(["read r2"]);
  await shot(page, "detail");
  await page.getByTestId("request-detail-close").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(panel).toBeVisible();
  const afterPanel = (await panel.boundingBox())!;
  expect(afterPanel).toEqual(beforePanel);
  await expect(panel.getByTestId("changes-item")).toHaveCount(2);
});
