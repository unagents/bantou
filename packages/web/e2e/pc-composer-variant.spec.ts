// PC browsers (pointer: fine, hover: hover) get the desktop composer at 1024px and up; crossing 1024px switches the version and keeps text, attachments and focus.
import { expect, test } from "./fixtures";
import { CONV, putConversationSession } from "./conversation-session.shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test.use({ viewport: { width: 1440, height: 900 } });

test("a PC browser gets the desktop version; crossing 1024px switches and keeps text, attachment and focus", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.addInitScript(() => {
    HTMLInputElement.prototype.click = function () {};
  });
  await page.route("**/api/sessions/*/attachments", (r) => r.fulfill({ json: { saved: ["/saved/p.png"], errors: [], attached: [{ id: "p.png", name: "p.png" }] } }));
  await page.goto(`/s/${CONV}`);
  const input = page.getByTestId("composer-input");
  const field = page.getByTestId("composer-field");
  await expect(input).toBeVisible();
  await expect(field).toHaveAttribute("data-variant", "desktop");
  await expect(page.getByTestId("composer-send")).toHaveCount(0);
  await page.getByTestId("composer-attach").click();
  await page.getByTestId("attach-file-input").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
  await input.click();
  await page.keyboard.type("keep me");
  for (const [w, variant] of [[900, "web"], [1023, "web"], [1024, "desktop"], [700, "web"], [1440, "desktop"]] as const) {
    await page.setViewportSize({ width: w, height: 900 });
    await expect(field).toHaveAttribute("data-variant", variant);
    await expect(input).toHaveValue("keep me");
    await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
    expect(await input.evaluate((el) => document.activeElement === el)).toBe(true);
    await expect(page.getByTestId("composer-send")).toHaveCount(variant === "web" ? 1 : 0);
  }
  expect(stack.sendMessageRequests).toEqual([]);
});

test("desktop version: type -> Enter -> blur returns to the opening height", async ({ page, stack }) => {
  putConversationSession(stack);
  await page.goto(`/s/${CONV}`);
  const input = page.getByTestId("composer-input");
  const field = page.getByTestId("composer-field");
  await expect(input).toBeVisible();
  const h0 = (await field.boundingBox())!.height;
  await input.click();
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await expect.poll(() => stack.sendMessageRequests.length).toBe(1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect.poll(async () => (await field.boundingBox())!.height).toBeCloseTo(h0, 0);
});
